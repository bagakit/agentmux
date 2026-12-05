import { Decoration, Extension, type Editor, type JSONContent } from '@tiptap/core'
import { ReactWidgetRenderer } from '@tiptap/react'
import type { FunctionComponent } from 'react'
import { recallMessageMarkdown, repeatsRecallLine } from './recall-card-markdown'
import { recallCardParagraph, recallOriginInCard, recallCardSourceHref, recallCardHref, RECALL_SOURCE_LINK_TITLE, type RecallCard } from '@agentmux/core/notebook-observation'
import { createSemanticIconElement } from '@agentmux/client-ui/icons'

type Block = Editor['state']['doc']

// Editing another block preserves the immutable paragraph and its parsed projection.
function messageConversion() {
  const results = new WeakMap<Block, ReturnType<typeof recallMessageMarkdown>>()
  return (card: Block) => {
    if (card.childCount !== 3 || card.firstChild?.type.name !== 'heading' || !recallCardSourceHref(card.lastChild!.toJSON())) return
    const body = card.child(1)
    if (!results.has(body)) results.set(body, recallMessageMarkdown(body.toJSON()))
    return results.get(body)
  }
}

type MessageReader = FunctionComponent<{ content: JSONContent }>
type Position = ReturnType<Block['resolve']>

// The position may have moved since the widget was drawn. Resolve the card
// again before allowing an action to touch the live editor.
function cardAction(at: number, id: string, name: string, label: string, run: (here: Position) => void) {
  return Decoration.Widget(at, (view, getPos) => {
    const button = view.dom.ownerDocument.createElement('button')
    button.type = 'button'
    button.className = 'note-recall-' + name
    button.contentEditable = 'false'
    button.textContent = label
    button.addEventListener('click', () => {
      const position = getPos()
      if (!view.editable || view.composing || position === undefined) return
      const here = view.state.doc.resolve(position)
      if (here.depth < 2 || here.node(-1).type.name !== 'noteCard' || here.node(-1).attrs.blockId !== id) return
      run(here)
    })
    return button
  }, { side: -1, marks: [], stopEvent: () => true, ignoreSelection: true, key: JSON.stringify([id, name, label]) })
}

function messageDecorations(projected: WeakSet<Block>) {
  const sources = new Set<string>()
  const convert = messageConversion()
  const repeatedTitles = new WeakMap<Block, { line: string; repeated: boolean }>()
  return (editor: Editor, Reader: MessageReader, card: Block, pos: number, title: string, current: Block, out: Decoration[]) => {
    const first = card.firstChild
    if (first?.type.name !== 'heading' || card.childCount < 3) return
    const id = card.attrs.blockId, at = pos + first.nodeSize, body = card.child(1)
    const reading = convert(card)
    const source = sources.has(id) || current === body
    const line = reading?.firstLine ?? (body.type.name === 'heading' ? body.textContent : '')
    if (line && !(reading && source) && !first.attrs.blockId && first.content.size &&
      first.content.content.every(part => part.isText && !part.marks.length)) {
      if (repeatedTitles.get(first)?.line !== line) repeatedTitles.set(first, { line, repeated: repeatsRecallLine(title, line) })
      if (repeatedTitles.get(first)?.repeated && current !== first) {
        projected.add(first)
        out.push(Decoration.Inline(pos + 2, at, { class: 'note-recall-duplicate' }))
        if (!reading) out.push(cardAction(at, id, 'edit-title', '编辑标题', here => {
          editor.commands.setTextSelection(here.pos)
          editor.view.focus()
        }))
      }
    }
    if (!reading) return
    if (!source) {
      projected.add(body)
      out.push(ReactWidgetRenderer<{ content: JSONContent }>(Reader, { editor, pos: at + 1, as: 'div',
        key: 'recall-preview:' + id, props: { content: reading.content }, className: 'note-recall-rendered',
        stopEvent: () => true, ignoreSelection: true }))
      out.push(Decoration.Node(at + 1, at + 1 + body.nodeSize, { class: 'note-recall-literal' }))
    }
    out.push(cardAction(at, id, 'source-toggle', source ? '预览' : '原文', here => {
      if (source) sources.delete(id)
      else sources.add(id)
      const chain = editor.chain().setMeta('recallSource', true)
      if (source && editor.state.selection.$from.parent === here.node(-1).child(1)) chain.setTextSelection(here.pos)
      chain.run()
    }))
    out.push(cardAction(at, id, 'convert', '转为可编辑正文', here => {
      const card = here.node(-1)
      const blocks = convert(card)?.content.content
      if (!blocks) return
      const start = here.after(), nodes = blocks.map(block => editor.schema.nodeFromJSON(block))
      const tr = editor.state.tr.replaceWith(start, start + card.child(1).nodeSize, nodes)
      const end = start + nodes.reduce((size, node) => size + node.nodeSize, 0)
      let caret: number | undefined
      tr.doc.nodesBetween(start, end, (node, pos) => {
        if (node.isTextblock) caret ??= pos + 1
        return caret === undefined
      })
      sources.delete(id)
      editor.view.dispatch(tr)
      if (caret !== undefined) editor.commands.setTextSelection(caret)
      editor.view.focus()
    }))
  }
}

/** Show the source action at its existing paragraph without changing the editable document. */
export function noteRecallCardView(open: (card: RecallCard) => void, copy?: (blockId: string) => Promise<boolean>,
  Reader?: MessageReader) {
  const projected = new WeakSet<Block>()
  const renderMessage = messageDecorations(projected)
  return Extension.create({
    name: 'noteRecallCard',
    onBeforeCreate({ editor }) {
      let root: HTMLElement | undefined
      const openSource = (event: MouseEvent) => {
        const target = event.target as Element | null
        const source = target?.closest?.(`.note-recall-heading--source-line a[title="${RECALL_SOURCE_LINK_TITLE}"]`)
        if (!source || !root?.contains(source)) return
        event.preventDefault()
        event.stopPropagation()
        const view = editor.view
        const position = view.state.doc.resolve(view.posAtDOM(source, 0))
        const container = position.depth > 1 ? position.node(position.depth - 1) : undefined
        if (container?.type.name === 'noteCard') {
          const occurrence = recallOriginInCard(container.toJSON())
          if (occurrence) open(occurrence.card)
        } else {
          const occurrence = recallCardParagraph(position.parent.toJSON())
          if (occurrence?.sourceSeparated) open(occurrence.card)
        }
      }
      editor.on('mount', () => {
        root = editor.view.dom
        root.addEventListener('click', openSource, true)
      })
      editor.on('unmount', () => root?.removeEventListener('click', openSource, true))
    },
    addDecorations() {
      return {
        shouldUpdate: ({ tr, oldState, newState }) => {
          if (tr.docChanged || tr.getMeta('recallSource')) return true
          // Reveal the actual text as the caret enters a projected block.
          const before = oldState.selection.$from.parent, after = newState.selection.$from.parent
          return before !== after && (projected.has(before) || projected.has(after))
        },
        create: ({ state }) => {
          const decorations: Decoration[] = []
          const copyAt = (position: number, blockId: string) => {
            if (!copy) return
            decorations.push(Decoration.Widget(position, view => {
              const button = view.dom.ownerDocument.createElement('button')
              button.type = 'button'
              button.className = 'recall-card-link-copy'
              button.contentEditable = 'false'
              button.title = 'Copy card link'
              button.setAttribute('aria-label', button.title)
              button.append(createSemanticIconElement('object.link', view.dom.ownerDocument, { size: 14 }))
              button.addEventListener('click', () => { void copy(blockId).then(copied => {
                button.title = copied ? 'Card link copied' : 'Copy card link'
                button.setAttribute('aria-label', button.title)
              }) })
              return button
            }, { side: -1, marks: [], stopEvent: () => true, ignoreSelection: true, key: 'recall-copy:' + blockId }))
          }
          state.doc.descendants((node, pos, parent, index) => {
            if (node.type.name === 'noteCard') {
              const first = node.firstChild
              if (typeof node.attrs.blockId === 'string') copyAt(first?.isTextblock && first.type.name !== 'codeBlock'
                ? pos + 1 + first.nodeSize - 1 : pos + 1, node.attrs.blockId)
              const origin = recallOriginInCard(node.toJSON())
              if (origin && Reader && this.editor.isEditable) {
                renderMessage(this.editor, Reader, node, pos, origin.card.title, state.selection.$from.parent, decorations)
              }
              if (origin) node.forEach((child, offset) => {
                if (recallCardSourceHref(child.toJSON())) {
                  const start = pos + 1 + offset
                  decorations.push(Decoration.Node(start, start + child.nodeSize, { class: 'note-recall-heading--source-line' }))
                }
              })
              return false
            }
            if (node.type.name !== 'paragraph' || !node.attrs.blockId || !node.rangeHasMark(0, node.content.size, state.schema.marks.link!)) return
            const occurrence = recallCardParagraph(node.toJSON())
            if (!occurrence) return
            decorations.push(Decoration.Node(pos, pos + node.nodeSize, { class: occurrence.sourceSeparated
              ? 'note-recall-heading note-recall-heading--source-line' : 'note-recall-heading' }))
            if (index === 0 && parent?.type.name === 'blockquote' && parent.attrs.blockId) {
              decorations.push(Decoration.Node(pos - 1, pos - 1 + parent.nodeSize, { class: 'note-recall-card' }))
            }
            copyAt(pos + node.nodeSize - 1, occurrence.blockId)
            if (occurrence.sourceSeparated) return
            decorations.push(Decoration.Widget(pos + node.nodeSize - 1, view => {
              const button = view.dom.ownerDocument.createElement('button')
              button.type = 'button'
              button.className = 'note-recall-origin'
              button.contentEditable = 'false'
              button.append(createSemanticIconElement('object.link', view.dom.ownerDocument, { size: 13 }), 'Original message')
              button.setAttribute('aria-label', 'Open original message')
              button.addEventListener('click', () => open(occurrence.card))
              return button
            }, { side: 1, marks: [], stopEvent: () => true, ignoreSelection: true,
              key: JSON.stringify([occurrence.blockId, recallCardHref(occurrence.card), occurrence.card.title]) }))
          })
          return decorations
        }
      }
    }
  })
}

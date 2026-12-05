import { Decoration, Extension, type Editor, type JSONContent } from '@tiptap/core'
import { ReactWidgetRenderer } from '@tiptap/react'
import type { FunctionComponent } from 'react'
import { closeHistory } from '@agentmux/client-ui/note/note-editor-extensions'
import { recallCardReading } from './recall-card-markdown'
import { recallCardParagraph, recallCardHref, RECALL_SOURCE_LINK_TITLE, type RecallCard } from '@agentmux/core/notebook-observation'
import { createSemanticIconElement } from '@agentmux/client-ui/icons'

type Block = Editor['state']['doc']

type Reading = NonNullable<ReturnType<typeof recallCardReading>>
type Selection = Editor['state']['selection']

// Positions belong to this transaction. Only the reading of an immutable
// card can be reused when an earlier block moves it.
function cardReader(mode: 'editor' | 'projected') {
  const readings = new WeakMap<Block, Reading | undefined>()
  return (block: Block) => {
    if (!readings.has(block)) readings.set(block, recallCardReading(block.toJSON(), mode))
    return readings.get(block)
  }
}

function offset(card: Block, index: number) {
  let size = 0
  for (let i = 0; i < index; i++) size += card.child(i).nodeSize
  return size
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
      if (here.depth < 2 || here.node(-1).attrs.blockId !== id) return
      run(here)
    })
    return button
  }, { side: -1, marks: [], stopEvent: () => true, ignoreSelection: true, key: JSON.stringify([id, name, label]) })
}

function convertBody(editor: Editor, start: number, body: Block, blocks: JSONContent[]) {
  const nodes = blocks.map(block => editor.schema.nodeFromJSON(block))
  editor.commands.command(({ tr, commands }) => {
    closeHistory(tr).replaceWith(start, start + body.nodeSize, nodes)
    const end = start + nodes.reduce((size, node) => size + node.nodeSize, 0)
    let caret: number | undefined
    tr.doc.nodesBetween(start, end, (node, pos) => {
      if (node.isTextblock) caret ??= pos + 1
      return caret === undefined
    })
    return caret === undefined ? commands.setNodeSelection(start) : commands.setTextSelection(caret)
  })
  editor.view.dispatch(closeHistory(editor.state.tr))
  editor.view.focus()
}

function messageDecorations(read: ReturnType<typeof cardReader>, projected: WeakSet<Block>) {
  const sources = new Set<string>()
  return (editor: Editor, Reader: MessageReader, card: Block, pos: number, reading: Reading, selection: Selection, out: Decoration[]) => {
    const { preview, bodyIndex, hideTitle, heading, sourceIndex } = reading
    if (!preview && !hideTitle) return
    const id = card.attrs.blockId
    const anchor = heading ? 0 : sourceIndex
    const at = pos + offset(card, anchor) + card.child(anchor).nodeSize
    const start = pos + 1 + offset(card, bodyIndex)
    const body = preview ? card.child(bodyIndex) : undefined
    const selected = body && selection.from < start + body.nodeSize && selection.to > start
    const source = !!preview && (selected || sources.has(id))
    if (hideTitle && !source) {
      const title = card.child(0)
      projected.add(title)
      if (selection.from > at || selection.to < pos + 2) {
        out.push(Decoration.Inline(pos + 2, at, { class: 'note-recall-duplicate' }))
        if (!preview) out.push(cardAction(at, id, 'edit-title', '编辑标题', here => {
          editor.commands.setTextSelection(here.pos)
          editor.view.focus()
        }))
      }
    }
    if (!preview || !body) return
    projected.add(body)
    if (!source) {
      out.push(ReactWidgetRenderer<{ content: JSONContent }>(Reader, { editor, pos: start, as: 'div',
        key: 'recall-preview:' + id, props: { content: preview }, className: 'note-recall-rendered',
        stopEvent: () => true, ignoreSelection: true }))
      out.push(Decoration.Node(start, start + body.nodeSize, { class: 'note-recall-literal' }))
    }
    out.push(cardAction(at, id, 'source-toggle', source ? '预览' : '原文', here => {
      if (source) sources.delete(id)
      else sources.add(id)
      const chain = editor.chain().setMeta('recallSource', true)
      const current = editor.state.selection
      if (source && current.from < here.end(-1) && current.to > here.start(-1)) {
        // Do not leave a selection inside the hidden source or re-open the folded title.
        const owner = here.node(-1), live = read(owner)
        if (live) chain.setTextSelection(here.start(-1) + offset(owner, live.sourceIndex) + 1)
      }
      chain.run()
    }))
    out.push(cardAction(at, id, 'convert', '转为可编辑正文', here => {
      const current = here.node(-1)
      const live = read(current)
      if (!live?.preview) return
      sources.delete(id)
      convertBody(editor, here.before(-1) + 1 + offset(current, live.bodyIndex), current.child(live.bodyIndex), live.preview.content)
    }))
  }
}

/** Show the source action at its existing paragraph without changing the editable document. */
export function noteRecallCardView(open: (card: RecallCard, blockId: string) => void, copy?: (blockId: string) => Promise<boolean>,
  Reader?: MessageReader) {
  const projected = new WeakSet<Block>()
  const read = cardReader(Reader ? 'editor' : 'projected')
  const renderMessage = messageDecorations(read, projected)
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
          const occurrence = read(container)?.origin
          if (occurrence) open(occurrence.card, occurrence.blockId)
        } else {
          const occurrence = recallCardParagraph(position.parent.toJSON())
          if (occurrence?.sourceSeparated) open(occurrence.card, occurrence.blockId)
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
          if (!tr.selectionSet) return false
          const before = oldState.selection, after = newState.selection
          if (before.$from.parent === after.$from.parent && before.$to.parent === after.$to.parent &&
            before.empty === after.empty) return false
          return !before.empty || !after.empty || projected.has(before.$from.parent) || projected.has(after.$from.parent)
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
              const reading = read(node)
              if (reading) {
                if (Reader && this.editor.isEditable) renderMessage(this.editor, Reader, node, pos, reading, state.selection, decorations)
                const start = pos + 1 + offset(node, reading.sourceIndex)
                decorations.push(Decoration.Node(start, start + node.child(reading.sourceIndex).nodeSize, { class: 'note-recall-heading--source-line' }))
              }
              return false
            }
            if (node.type.name === 'blockquote' && Reader && this.editor.isEditable && node.attrs.blockId && node.firstChild?.attrs.blockId) {
              const reading = read(node)
              if (reading) renderMessage(this.editor, Reader, node, pos, reading, state.selection, decorations)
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
              button.addEventListener('click', () => open(occurrence.card, occurrence.blockId))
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

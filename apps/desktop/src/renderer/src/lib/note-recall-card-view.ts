import { Decoration, Extension } from '@tiptap/core'
import { recallCardParagraph, recallOriginInCard, recallCardSourceHref, recallCardHref, RECALL_SOURCE_LINK_TITLE, type RecallCard } from '@agentmux/core/notebook-observation'
import { createSemanticIconElement } from '@agentmux/client-ui/icons'

/** Show the source action at its existing paragraph without changing the editable document. */
export function noteRecallCardView(open: (card: RecallCard) => void, copy?: (blockId: string) => Promise<boolean>) {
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
        shouldUpdate: ({ tr }) => tr.docChanged,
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
              if (recallOriginInCard(node.toJSON())) node.forEach((child, offset) => {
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

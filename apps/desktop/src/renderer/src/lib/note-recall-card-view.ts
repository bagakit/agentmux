import { Decoration, Extension } from '@tiptap/core'
import { recallCardBlocks, recallCardHref, type RecallCard } from '@agentmux/core/notebook-observation'
import { createSemanticIconElement } from '@agentmux/client-ui/icons'

/** Show the source action at its existing paragraph without changing the editable document. */
export function noteRecallCardView(open: (card: RecallCard) => void) {
  return Extension.create({
    name: 'noteRecallCard',
    addDecorations() {
      return {
        shouldUpdate: ({ tr }) => tr.docChanged,
        create: ({ state }) => {
          const decorations: Decoration[] = []
          state.doc.descendants((node, pos, parent, index) => {
            if (node.type.name !== 'paragraph' || !node.attrs.blockId ||
              !node.firstChild?.marks.some(mark => mark.type.name === 'link' && mark.attrs.href?.startsWith('amux://recall-card/'))) return
            const occurrence = recallCardBlocks(node.toJSON())[0]
            if (!occurrence) return
            decorations.push(Decoration.Node(pos, pos + node.nodeSize, { class: 'note-recall-heading' }))
            if (index === 0 && parent?.type.name === 'blockquote' && parent.attrs.blockId) {
              decorations.push(Decoration.Node(pos - 1, pos - 1 + parent.nodeSize, { class: 'note-recall-card' }))
            }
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

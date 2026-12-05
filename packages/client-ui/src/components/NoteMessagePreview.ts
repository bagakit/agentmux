import { Decoration, type Editor, type JSONContent } from '@tiptap/core'
import { DOMSerializer, type Node } from '@tiptap/pm/model'
import { ReactRenderer } from '@tiptap/react'
import { NoteCodePresentation } from './NoteCodeBlock.js'
import { NoteFormulaPreview } from './NoteMath.js'
import { NoteRawPresentation } from './NoteRawBlock.js'

const dispose = new WeakMap<globalThis.Node, () => void>()

/** Only for the identity-free document produced by noteBlocksFromMessageMarkdown.
 * Ordinary prose uses the enclosing Note schema and link owner. Only rich leaves
 * need React, so a long Note still has one editor, history and selection. */
export function noteMessagePreview(editor: Editor, pos: number, key: string, content: JSONContent) {
  return Decoration.Widget(pos, view => {
    const document = view.dom.ownerDocument
    const body = document.createElement('div')
    body.className = 'note-message-preview note-embedded-content'
    body.setAttribute('aria-label', 'Markdown 预览')

    const leaves: ReactRenderer[] = []
    function leaf(node: Node) {
      const formula = node.type.name === 'noteMathBlock' || node.type.name === 'noteMathInline'
      const component = formula ? NoteFormulaPreview : node.type.name === 'codeBlock' ? NoteCodePresentation : NoteRawPresentation
      const renderer = new ReactRenderer(component, { editor, props: { node }, as: node.isInline ? 'span' : 'div',
        className: formula ? node.isInline ? 'note-formula' : 'note-formula note-formula--block' : '' })
      leaves.push(renderer)
      return renderer.element
    }
    const base = DOMSerializer.fromSchema(editor.schema)
    const serializer = new DOMSerializer({ ...base.nodes, codeBlock: leaf, noteRawBlock: leaf,
      noteMathBlock: leaf, noteMathInline: leaf }, base.marks)
    serializer.serializeFragment(editor.schema.nodeFromJSON(content).content, { document }, body)
    for (const checkbox of body.querySelectorAll<HTMLInputElement>('input[type=checkbox]')) {
      checkbox.disabled = true
      checkbox.setAttribute('aria-label', checkbox.closest('li')?.textContent || 'Task')
    }
    for (const table of body.querySelectorAll('table')) {
      const wrapper = document.createElement('div')
      wrapper.className = 'tableWrapper'
      table.replaceWith(wrapper)
      wrapper.append(table)
    }
    if (leaves.length) dispose.set(body, () => leaves.forEach(leaf => leaf.destroy()))
    return body
  }, { key, stopEvent: () => true, ignoreSelection: true, destroy: root => dispose.get(root)?.() })
}

import { parseAmuxObjectLink } from '@agentmux/core/sharing'
import { NoteRawBlock } from './NoteRawBlock.js'
import { Extension } from '@tiptap/core'
import { DOMSerializer } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import type { NodeViewConstructor } from '@tiptap/pm/view'
import { noteContentExtensions } from '../note/note-content-schema.js'
import { NoteImage } from './NoteImage.js'
import { NoteCodeBlock } from './NoteCodeBlock.js'
import { NoteMathInline, NoteMathBlock } from './NoteMath.js'

// Provenance has no DOM attributes in the canonical schema. Updating that saved
// metadata must not recreate an ancestor of a focused formula or diagram editor.
const provenanceContainerView: NodeViewConstructor = (node, view) => {
  const rendered = DOMSerializer.renderSpec(view.dom.ownerDocument, node.type.spec.toDOM!(node))
  let current = node
  return { ...rendered, update(next) {
    if (!current.hasMarkup(next.type, { ...next.attrs, provenance: current.attrs.provenance }, next.marks)) return false
    current = next
    return true
  } }
}
const provenanceContainers = Extension.create({
  name: 'noteProvenanceContainers',
  addProseMirrorPlugins() {
    return [new Plugin({ props: { nodeViews: {
      paragraph: provenanceContainerView, heading: provenanceContainerView,
      listItem: provenanceContainerView, blockquote: provenanceContainerView, noteCard: provenanceContainerView
    } } })]
  }
})

/** GFM cells use one inline flow, so Enter keeps the caret inside the same cell. */
const noteTableEnter = Extension.create({
  name: 'noteTableEnter', priority: 1100,
  addKeyboardShortcuts() { return { Enter: () => (this.editor.isActive('tableCell') || this.editor.isActive('tableHeader')) && this.editor.commands.setHardBreak() } }
})

/** Client-only node views share the canonical schema used by files and public writes. */
export function noteRichContentExtensions() {
  return [...noteContentExtensions({ codeBlock: false, link: {
    openOnClick: false,
    protocols: ['amux'],
    isAllowedUri: (href: string, { defaultValidate }: { defaultValidate: (href: string) => boolean }) => {
      if (!/^amux:/iu.test(href)) return defaultValidate(href)
      try { return parseAmuxObjectLink(href).kind === 'recall' } catch { return false }
    }
  } }).map(extension => extension.name === 'noteRawBlock' ? NoteRawBlock
    : extension.name === 'image' ? NoteImage : extension.name === 'noteMathInline' ? NoteMathInline
    : extension.name === 'noteMathBlock' ? NoteMathBlock : extension), NoteCodeBlock, noteTableEnter, provenanceContainers]
}
export { noteMessagePreview } from './NoteMessagePreview.js'

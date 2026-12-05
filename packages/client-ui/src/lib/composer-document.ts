import type { JSONContent } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { splitPastedImageReferences } from './pasted-image-reference.js'
import { encodeSemanticReference, expandSemanticReferences, parseComposerDraft, selectedImageReference, type ComposerSemanticReference } from './composer-semantic-reference.js'
import { uniqueImageReferences, type ConversationImageReference } from './conversation-image-references.js'

function paragraph(line: string): JSONContent {
  const content = parseComposerDraft(line).flatMap((part): JSONContent[] => {
    if ('text' in part) return splitPastedImageReferences(part.text).map(segment => segment.kind === 'image'
      ? { type: 'pastedImage', attrs: { text: segment.text, path: segment.path } }
      : { type: 'text', text: segment.text })
    const image = selectedImageReference(part.reference)
    const parsed = image && splitPastedImageReferences(image.text).find(segment => segment.kind === 'image')
    return parsed?.kind === 'image'
      ? [{ type: 'pastedImage', attrs: { text: part.raw, path: parsed.path } }]
      : [{ type: 'toolReference', attrs: part.reference }]
  })
  return { type: 'paragraph', content }
}

export function draftDocument(value: string): JSONContent {
  return { type: 'doc', content: value.split('\n').map(paragraph) }
}

function atomText(type: string | undefined, attrs: JSONContent['attrs']): string {
  if (type === 'pastedImage') return attrs?.text ?? ''
  if (type === 'toolReference') return encodeSemanticReference(attrs as ComposerSemanticReference)
  return type === 'hardBreak' ? '\n' : ''
}

export function documentDraft(doc: JSONContent): string {
  if (doc.type === 'text') return doc.text ?? ''
  if (!doc.content) return atomText(doc.type, doc.attrs)
  return doc.content.map(documentDraft).join(doc.type === 'doc' ? '\n' : '')
}

export type ComposerDocument = {
  readonly text: string
  readonly images: readonly ConversationImageReference[]
  readonly numberedImages: readonly { position: number; number: number }[]
  readonly textRuns: readonly { start: number; end: number; position: number }[]
  /** Map an editor position to a UTF-16 offset in the durable draft, including full reference tokens. */
  offsetAt(position: number): number
}

const documents = new WeakMap<Node, ComposerDocument>()
const atoms = new WeakMap<Node, { text: string; image: ConversationImageReference | undefined }>()

function readAtom(node: Node) {
  const cached = atoms.get(node)
  if (cached) return cached
  const text = atomText(node.type.name, node.attrs)
  const image = node.type.name === 'pastedImage' ? { path: node.attrs.path, text: expandSemanticReferences(text) } : undefined
  const atom = { text, image }
  atoms.set(node, atom)
  return atom
}

/** ProseMirror documents are immutable. Selection-only transactions share the same projection. */
export function projectComposerDocument(doc: Node): ComposerDocument {
  const current = documents.get(doc)
  if (current) return current
  const images: ConversationImageReference[] = []
  const numberedImages: { position: number; number: number }[] = []
  const textRuns: { start: number; end: number; position: number }[] = []
  // Editor and source positions advance together except across paragraph edges and atoms.
  const boundaries: { position: number; offset: number }[] = []
  let text = '', ordinal = 0
  doc.forEach((block, blockOffset, index) => {
    if (index) text += '\n'
    const base = blockOffset + 1
    boundaries.push({ position: base, offset: text.length })
    block.forEach((node, offset) => {
      const position = base + offset
      if (node.isText) {
        const start = text.length
        text += node.text!
        textRuns.push({ start, end: text.length, position })
        return
      }
      const atom = readAtom(node)
      text += atom.text
      if (atom.image) {
        images.push(atom.image)
        ordinal++
      } else if (node.attrs.kind === 'image') numberedImages.push({ position, number: ++ordinal })
      boundaries.push({ position: position + node.nodeSize, offset: text.length })
    })
  })
  const projection: ComposerDocument = {
    text, images: uniqueImageReferences(images), numberedImages, textRuns,
    offsetAt(position) {
      let low = 0, high = boundaries.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (boundaries[mid]!.position <= position) low = mid + 1
        else high = mid
      }
      const previous = boundaries[low - 1]
      return previous ? Math.min(text.length, previous.offset + position - previous.position) : 0
    }
  }
  documents.set(doc, projection)
  return projection
}

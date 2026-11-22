import { Extension, Mark, Node, getSchema } from '@tiptap/core'
import StarterKit, { type StarterKitOptions } from '@tiptap/starter-kit'
import { NoteImageNode, NoteTaskItemNode, NoteTaskListNode, NoteBulletListNode, NoteOrderedListNode, NoteTableNode, NoteTableRowNode, NoteTableCellNode, NoteTableHeaderNode } from './note-rich-blocks.js'
export { NoteImageNode, NoteTaskItemNode, NoteTaskListNode, NoteTableNode, NoteTableCellNode, NoteTableHeaderNode } from './note-rich-blocks.js'
import { NoteRawBlockNode } from './note-raw-block.js'
export { NoteRawBlockNode } from './note-raw-block.js'
import { NoteMathInlineNode, NoteMathBlockNode } from './note-math.js'
export { NoteMathInlineNode, NoteMathBlockNode } from './note-math.js'

export const NOTE_BLOCK_TYPES = ['paragraph', 'heading', 'codeBlock', 'noteRawBlock', 'noteMathBlock', 'table', 'taskItem', 'listItem', 'blockquote', 'horizontalRule', 'blockReference', 'noteInclude', 'noteCard'] as const

/** A card is the address of its ordinary Markdown. Structural references and includes still own their endpoints. */
export function noteBlockNeedsAddress(type: string, insideCard: boolean): boolean {
  return insideCard ? type === 'blockReference' || type === 'noteInclude' : NOTE_BLOCK_TYPES.some(block => block === type)
}

const NoteDocumentNode = Node.create({
  name: 'doc',
  topNode: true,
  content: '(block | noteCard)+'
})

const NoteCardNode = Node.create({
  name: 'noteCard',
  content: 'block+',
  defining: true,
  parseHTML() { return [{ tag: 'article[data-note-card]' }] },
  renderHTML({ HTMLAttributes }) {
    return ['article', { ...HTMLAttributes, 'data-note-card': '', class: 'recall-knowledge-card' }, 0]
  }
})

const BlockIdentity = Extension.create({
  name: 'noteBlockIdentity',
  addGlobalAttributes() {
    return [{ types: [...NOTE_BLOCK_TYPES], attributes: { blockId: { default: null,
      parseHTML: element => element.getAttribute('data-block-id'),
      renderHTML: attrs => attrs.blockId ? { 'data-block-id': attrs.blockId } : {}
    }, provenance: { default: null, parseHTML: () => null, renderHTML: () => ({}) } } }]
  }
})

export const NoteBlockReferenceNode = Node.create({
  name: 'blockReference',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      referenceId: { default: null, parseHTML: element => element.getAttribute('data-reference-id'), renderHTML: attrs => attrs.referenceId ? { 'data-reference-id': attrs.referenceId } : {} },
      target: { default: null, parseHTML: element => {
        try { return JSON.parse(element.getAttribute('data-note-target') ?? 'null') } catch { return null }
      }, renderHTML: attrs => attrs.target ? { 'data-note-target': JSON.stringify(attrs.target) } : {} },
      mode: { default: 'reference', parseHTML: element => element.getAttribute('data-note-reference-mode'), renderHTML: attrs => ({ 'data-note-reference-mode': attrs.mode }) }
    }
  },
  parseHTML() { return [{ tag: 'div[data-note-block-reference]' }] },
  renderHTML({ HTMLAttributes }) { return ['div', { ...HTMLAttributes, 'data-note-block-reference': '' }] }
})
/** Includes address a whole shared file, independently of its editable internal paragraphs. */
export const NoteIncludeNode = Node.create({
  name: 'noteInclude', group: 'block', atom: true,
  addAttributes() { return {
    referenceId: { default: null, renderHTML: () => ({}) }, noteId: { default: null, renderHTML: () => ({}) }, workspaceId: { default: null, renderHTML: () => ({}) }, forwardedBlockIds: { default: null, renderHTML: () => ({}) }, path: { default: null, renderHTML: () => ({}) }
  } },
  parseHTML() { return [{ tag: 'div[data-note-include]', getAttrs: element => {
    try { return JSON.parse((element as HTMLElement).getAttribute('data-note-include') ?? 'null') } catch { return false }
  } }] },
  renderHTML({ node, HTMLAttributes }) { return ['div', { ...HTMLAttributes, 'data-note-include': JSON.stringify({ referenceId: node.attrs.referenceId, noteId: node.attrs.noteId, path: node.attrs.path, ...(typeof node.attrs.workspaceId === 'string' ? { workspaceId: node.attrs.workspaceId } : {}), ...(Array.isArray(node.attrs.forwardedBlockIds) && node.attrs.forwardedBlockIds.length ? { forwardedBlockIds: node.attrs.forwardedBlockIds } : {}) }) }] }
})
export const NoteInlineLinkNode = Node.create({
  name: 'noteLink', group: 'inline', inline: true, content: 'text*', marks: '',
  addAttributes() {
    return {
      referenceId: { default: null }, text: { default: '' }, target: { default: null }
    }
  },
  parseHTML() { return [{ tag: 'span[data-note-link]', getAttrs: element => {
    try { return JSON.parse((element as HTMLElement).getAttribute('data-note-link') ?? 'null') } catch { return false }
  } }] },
  renderHTML({ node }) { return ['span', { 'data-note-link': JSON.stringify(node.attrs) }, 0] },
  renderText({ node }) { return node.textContent }
})

/** CommonMark escaping is semantic: a literal wiki label must not become a query. */
const NoteWikiLiteral = Mark.create({ name: 'noteWikiLiteral', inclusive: false,
  parseHTML() { return [{ tag: 'span[data-note-wiki-literal]' }] },
  renderHTML() { return ['span', { 'data-note-wiki-literal': '' }, 0] }
})

/** Structure shared by the Markdown codec and the mounted Note editor. */
export function noteContentExtensions(editorKit?: Pick<Partial<StarterKitOptions>, 'codeBlock' | 'link'>) {
  return [StarterKit.configure({ document: false, trailingNode: false, bulletList: false, orderedList: false,
      ...(editorKit ?? { dropcursor: false, gapcursor: false, undoRedo: false, listKeymap: false }) }),
    NoteDocumentNode, NoteCardNode, BlockIdentity, NoteBlockReferenceNode, NoteIncludeNode, NoteInlineLinkNode, NoteWikiLiteral,
    NoteImageNode, NoteBulletListNode, NoteOrderedListNode, NoteTaskListNode, NoteTaskItemNode, NoteTableNode, NoteTableRowNode,
    NoteTableCellNode, NoteTableHeaderNode, NoteRawBlockNode, NoteMathInlineNode, NoteMathBlockNode]
}
export const noteContentSchema: ReturnType<typeof getSchema> = getSchema(noteContentExtensions())

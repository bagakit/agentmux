import type { JSONContent } from '@tiptap/core'
import { NOTE_SCHEMA } from './note-format.js'
import { recallCardBlocks, recallCardHref, RECALL_SOURCE_LINK_TITLE, type RecallCard } from '@agentmux/core/notebook-observation'
import { rewriteNoteMarkdownCopy, type NoteSharedMetadata } from '@agentmux/core/note-format'
export type { NoteLinkTarget, NoteInlineLinkAttributes } from '@agentmux/core/note-links'
export type { NoteBlockAuthorship, NoteBlockProvenance } from './note-provenance.js'
export { detachNoteForwardingDeclarations } from './note-markdown.js'
export { NOTE_BLOCK_TYPES } from './note-content-schema.js'
export { NOTE_SCHEMA, NOTE_FILE_EXTENSION, isNoteMarkdownPath } from './note-format.js'

export type NoteBlockTarget = { noteId: string; blockId: string }
export type NoteBlockReference = { referenceId: string; target: NoteBlockTarget; mode: 'reference' | 'embed' }
export type NoteInclude = { referenceId: string; noteId: string; path: string; workspaceId?: string; forwardedBlockIds?: string[] }
export type NoteDocument = { schema: typeof NOTE_SCHEMA; noteId: string; title?: string; journalDay?: string; content: JSONContent } & NoteSharedMetadata
export type NoteDocumentRead = { status: 'valid'; note: NoteDocument; unanchoredBlockCount: number } | { status: 'invalid'; raw: string; message: string; sourceRange?: NoteSourceRange }
export { inspectNoteCardSource, noteBlocksFromMessageMarkdown, serializeNoteDocument } from './note-markdown.js'
import { detachNoteForwardingDeclarations, parseNoteMarkdown, type NoteCardSource } from './note-markdown.js'
import { NoteSourceError, validateNoteDocument, type NoteSourceRange } from './note-document-validation.js'

/** Read original Markdown without repairing IDs or resolving a name to a target. */
export function readNoteDocument(raw: string, options?: { locateSource?: boolean; onCardSource?(source: NoteCardSource): void }): NoteDocumentRead {
  try {
    const locations = options?.locateSource ? new WeakMap<object, NoteSourceRange>() : undefined
    const note = parseNoteMarkdown(raw, locations, options?.onCardSource)
    return { status: 'valid', note, unanchoredBlockCount: validateNoteDocument(note, true, locations) }
  } catch (error) {
    return { status: 'invalid', raw, message: error instanceof Error ? error.message : String(error),
      ...(error instanceof NoteSourceError && error.sourceRange ? { sourceRange: error.sourceRange } : {}) }
  }
}

/** The same independent copy bytes are checked again by an original remote Files owner. */
export function prepareNoteCopy(raw: string, noteId: string, title: string): string {
  return rewriteNoteMarkdownCopy(detachNoteForwardingDeclarations(raw), noteId, title)
}

/** Collect confirmed saved addresses, including any existing shared-block forwarding. */
export function noteCardAddresses(source: string | NoteDocument) {
  const read = typeof source === 'string' ? readNoteDocument(source) : { status: 'valid' as const, note: source }
  if (read.status !== 'valid') return null
  const addresses = new Set<string>(), cards = new Map<string, readonly string[]>()
  function collect(node: JSONContent, children?: string[]) {
    const id = node.attrs?.blockId
    if (typeof id === 'string') { addresses.add(id); children?.push(id) }
    if (node.type === 'noteInclude') for (const forwarded of node.attrs?.forwardedBlockIds ?? []) addresses.add(forwarded)
    for (const child of node.content ?? []) collect(child, children)
  }
  for (const node of read.note.content.content ?? []) {
    if (node.type === 'noteCard' && typeof node.attrs?.blockId === 'string') {
      const children: string[] = []
      collect(node, children)
      cards.set(node.attrs.blockId, children.slice(1))
    } else collect(node)
  }
  return { noteId: read.note.noteId, addresses, cards }
}

/** IDs are supplied once by the creating owner; candidate names never determine content identity. */
export function newNoteDocument(draft: string, noteId: string, blockId: string, title?: string): NoteDocument {
  const content: JSONContent[] = []
  for (const [index, text] of draft.split(/\r?\n/).entries()) {
    if (index) content.push({ type: 'hardBreak' })
    if (text) content.push({ type: 'text', text })
  }
  return { schema: NOTE_SCHEMA, noteId, ...(title === undefined ? {} : { title }), content: { type: 'doc', content: [{ type: 'paragraph', attrs: { blockId }, ...(content.length ? { content } : {}) }] } }
}

/** Derived once per observed immutable Note revision. */
const cardOrigins = new WeakMap<NoteDocument, ReadonlyMap<string, ReturnType<typeof recallCardBlocks<JSONContent>>[number]>>()

export function recallOriginsForNote(note: NoteDocument) {
  let origins = cardOrigins.get(note)
  if (!origins) {
    origins = new Map(recallCardBlocks(note.content).map(occurrence => [occurrence.blockId, occurrence]))
    cardOrigins.set(note, origins)
  }
  return origins
}

/** Capture uses the same top-level block a person can write directly in Markdown. */
export function recallCardNoteBlock(card: RecallCard, blockId: string, blocks: readonly JSONContent[] = []): JSONContent {
  return { type: 'noteCard', attrs: { blockId }, content: [
    { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: card.title }] },
    ...blocks,
    { type: 'paragraph', content: [
      { type: 'text', text: 'Original message', marks: [{ type: 'link', attrs: { href: recallCardHref(card), title: RECALL_SOURCE_LINK_TITLE } }] }
    ] }
  ] }
}

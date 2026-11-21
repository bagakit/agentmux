import type { JSONContent } from '@tiptap/core'
import { NOTE_SCHEMA } from './note-format.js'
import { recallCardBlocks, recallCardHref, RECALL_SOURCE_LINK_TITLE, type RecallCard } from '@agentmux/core/notebook-observation'
import type { NoteSharedMetadata } from '@agentmux/core/note-format'
export type { NoteLinkTarget, NoteInlineLinkAttributes } from '@agentmux/core/note-links'
export type { NoteBlockAuthorship, NoteBlockProvenance } from './note-provenance.js'
export { NOTE_BLOCK_TYPES } from './note-content-schema.js'
export { NOTE_SCHEMA, NOTE_FILE_EXTENSION } from './note-format.js'

export type NoteBlockTarget = { noteId: string; blockId: string }
export type NoteBlockReference = { referenceId: string; target: NoteBlockTarget; mode: 'reference' | 'embed' }
export type NoteInclude = { referenceId: string; noteId: string; path: string; workspaceId?: string; forwardedBlockIds?: string[] }
export type NoteDocument = { schema: typeof NOTE_SCHEMA; noteId: string; title?: string; content: JSONContent } & NoteSharedMetadata
export type NoteDocumentRead = { status: 'valid'; note: NoteDocument; unanchoredBlockCount: number } | { status: 'invalid'; raw: string; message: string }
export { noteBlocksFromMessageMarkdown, serializeNoteDocument } from './note-markdown.js'
import { parseNoteMarkdown } from './note-markdown.js'
import { validateNoteDocument } from './note-document-validation.js'

/** Read original Markdown without repairing IDs or resolving a name to a target. */
export function readNoteDocument(raw: string): NoteDocumentRead {
  try { const note = parseNoteMarkdown(raw); const unanchoredBlockCount = validateNoteDocument(note, true); return { status: 'valid', note, unanchoredBlockCount } }
  catch (error) { return { status: 'invalid', raw, message: error instanceof Error ? error.message : String(error) } }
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

export function noteHasRecallCard(note: NoteDocument, blockId: string): boolean {
  return Boolean(note.content.content?.some(block => block.type === 'noteCard' && block.attrs?.blockId === blockId) ||
    recallOriginsForNote(note).has(blockId))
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

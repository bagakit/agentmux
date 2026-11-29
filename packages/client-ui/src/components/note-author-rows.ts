import type { Node as DocumentNode } from '@tiptap/pm/model'
import { NOTE_BLOCK_TYPES } from '../note/note-content-schema.js'
import { noteBlockContentFingerprint, readNoteBlockProvenance, type NoteBlockProvenance } from '../note/note-provenance.js'

export type AuthorEntry = {
  blockId: string
  scope: 'Item' | 'Quote' | 'Card' | 'Reference' | 'Block'
  provenance: NoteBlockProvenance | null
}

type Row = {
  entries: AuthorEntry[]
  parent: DocumentNode
  start: number
  end: number
  position: number
  inline: boolean
  continuation: boolean
  continues: boolean
}

// Editor transactions may preserve attrs across a local rewrite. Only the
// original snapshot can attest to the content that its editor actually wrote.
export function savedBlockAuthors(snapshot: DocumentNode) {
  let blocks: Map<string, DocumentNode> | undefined
  return (doc: DocumentNode, node: DocumentNode): NoteBlockProvenance | null => {
    if (snapshot === doc) return readNoteBlockProvenance(node.attrs.provenance)
    if (!blocks) {
      blocks = new Map()
      snapshot.descendants(block => {
        if (block.attrs.blockId) blocks!.set(block.attrs.blockId, block)
      })
    }
    const saved = blocks.get(node.attrs.blockId)
    const record = readNoteBlockProvenance(saved?.attrs.provenance)
    if (!saved || !record?.lastEdited || saved === node) return record
    return noteBlockContentFingerprint(saved.toJSON()) === noteBlockContentFingerprint(node.toJSON())
      ? record : { created: record.created, lastEdited: null }
  }
}

const types: ReadonlySet<string> = new Set(NOTE_BLOCK_TYPES)
export function noteAuthorRows(doc: DocumentNode, read: ReturnType<typeof savedBlockAuthors>) {
  const rows: Row[] = []
  doc.descendants((node, pos, parent) => {
    const type = node.type.name
    if (!parent || !types.has(type) || !node.attrs.blockId) return
    const scope = type === 'noteInclude' || type === 'blockReference' ? 'Reference'
      : type === 'taskItem' || type === 'listItem' ? 'Item'
      : type === 'blockquote' ? 'Quote' : type === 'noteCard' ? 'Card' : 'Block'
    const entry = { blockId: node.attrs.blockId as string, scope, provenance: read(doc, node) } satisfies AuthorEntry
    // The first text row of a container shares its control, even when the
    // item's checked state and its paragraph have different authors.
    const firstText = node.firstChild?.isTextblock && ['paragraph', 'heading'].includes(node.firstChild.type.name)
    const inline = type === 'paragraph' || type === 'heading'
    const position = pos + (inline ? 1 : firstText ? 2 : 0)
    const last = rows.at(-1)
    if (last?.position === position) last.entries.push(entry)
    else rows.push({ entries: [entry], position, parent, start: pos, end: pos + node.nodeSize, inline: inline || Boolean(firstText), continuation: false, continues: false })
  })
  let prior: Row | undefined
  for (const row of rows) {
    const editor = row.entries.at(-1)!.provenance?.lastEdited?.actor
    const same = (entry: AuthorEntry) => {
      const other = entry.provenance?.lastEdited?.actor
      return editor && editor.kind === other?.kind && editor.id === other.id && entry.scope !== 'Reference'
    }
    if (prior && prior.parent === row.parent && prior.end === row.start
        && row.entries.every(same) && prior.entries.every(same)) {
      prior.continues = true
      row.continuation = true
    }
    prior = row
  }
  return rows
}

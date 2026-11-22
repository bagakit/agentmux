import type { JSONContent } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { parseNoteWikiQuery, scanNoteWikiLinks, type NoteInlineLinkAttributes, type NoteLinkTarget, type NoteWikiQuery, type NoteWikiToken } from '@agentmux/core/note-links'
import type { NoteGraphTarget } from '@agentmux/core/notebook-observation'
import type { NoteDocument } from './note-document.js'
import { NOTE_BLOCK_TYPES } from './note-content-schema.js'
import { noteMathRanges } from './note-math.js'

export type PendingNoteWikiLink = { referenceId: string; text: string; query: NoteWikiQuery }
export type IndexedNoteReference = { blockId: string; target: NoteGraphTarget; mode: 'reference' | 'embed' | 'link'; occurrence:
  | { kind: 'stored'; referenceId: string } | { kind: 'text'; from: number; to: number } }
/** The visible wiki syntax is ordinary text, including its editable delimiters. */
export function noteInlineLinkContent(attrs: NoteInlineLinkAttributes): JSONContent {
  return { type: 'noteLink', attrs, content: [{ type: 'text', text: `[[${attrs.text}]]` }] }
}
/** Former bound Markdown labels were arbitrary text, rather than wiki queries. */
export function noteWikiQueryForLabel(text: string): string {
  return parseNoteWikiQuery(text).status === 'valid' ? text : text.replace(/[\\#\[\]^]/gu, '\\$&')
}
export function noteInlineQuery(text: string): string | null {
  const tokens = scanNoteWikiLinks(text), token = tokens[0]
  return tokens.length === 1 && token?.from === 0 && token.to === text.length ? token.text : null
}
/** Shared indexes include the same text that a person can select and edit. */
export function noteSemanticText(node: ProseMirrorNode, blockSeparator = ''): string {
  if (node.type.name === 'noteRawBlock') return node.attrs.source
  if (node.type.name === 'noteMathInline' || node.type.name === 'noteMathBlock') return node.attrs.latex
  return node.textBetween(0, node.content.size, blockSeparator, leaf => leaf.type.name === 'noteLink' ? `[[${String(leaf.attrs.text)}]]` : ['noteMathInline', 'noteMathBlock'].includes(leaf.type.name) ? String(leaf.attrs.latex) : leaf.type.name === 'noteRawBlock' ? String(leaf.attrs.source) : leaf.type.name === 'image' ? String(leaf.attrs.alt ?? '') : leaf.type.name === 'hardBreak' ? '\n' : '')
}
const eligible = (node: JSONContent) => node.type === 'text' && !node.marks?.some(mark => mark.type === 'code' || mark.type === 'link' || mark.type === 'noteWikiLiteral')
/** One text-run adapter for the writer and saved-file index; marks never create another lexer. */
function runs(children: readonly JSONContent[], accept: (run: readonly JSONContent[], from: number, tokens: readonly NoteWikiToken[]) => void) {
  let start = 0, at = 0
  while (at < children.length) {
    if (!eligible(children[at]!)) { at++; continue }
    start = at
    while (at < children.length && eligible(children[at]!)) at++
    const run = children.slice(start, at), tokens = scanNoteWikiLinks(run.map(node => node.text ?? '').join(''))
    if (tokens.length) accept(run, start, tokens)
  }
}
/** Inline PM offsets for incremental editor transactions, sharing the writer's eligibility. */
export function noteWikiTextTokens(content: readonly JSONContent[], pendingMath = false): readonly NoteWikiToken[] {
  const offsets: number[] = []
  let offset = 0
  for (const node of content) { offsets.push(offset); offset += node.type === 'text' ? node.text?.length ?? 0 : node.type === 'noteLink' ? 2 + (node.content ?? []).reduce((size, child) => size + (child.text?.length ?? 0), 0) : 1 }
  const tokens: NoteWikiToken[] = []
  runs(content, (run, start, found) => {
    // Saved Markdown has already separated math from literal escaped dollars.
    // Only live input needs prospective delimiter protection before conversion.
    const ranges = pendingMath ? noteMathRanges(run.map(node => node.text ?? '').join(''), true) : []
    tokens.push(...found.filter(token => !ranges.some(range => token.from < range.to && token.to > range.from)).map(token => ({ ...token, from: offsets[start]! + token.from, to: offsets[start]! + token.to })))
  })
  return tokens
}
export function prepareNoteWikiLinks(note: NoteDocument, allocateReferenceId: () => string): { note: NoteDocument; pending: readonly PendingNoteWikiLink[] } {
  const pending: PendingNoteWikiLink[] = [], next = structuredClone(note)
  function remember(node: JSONContent) {
    if (node.type !== 'noteLink' || node.attrs?.target !== null) return
    const parsed = parseNoteWikiQuery(node.attrs.text)
    if (parsed.status === 'valid') pending.push({ referenceId: node.attrs.referenceId, text: node.attrs.text, query: parsed.query })
  }
  function visit(node: JSONContent, code = false) {
    if (node.type === 'noteLink') { remember(node); return }
    if (!node.content || code || node.type === 'codeBlock') return
    const replacements = new Map<number, { count: number; nodes: JSONContent[] }>()
    runs(node.content, (run, start, tokens) => {
      const nodes: JSONContent[] = []
      function slice(from: number, to: number) {
        let offset = 0
        for (const part of run) { const end = offset + (part.text?.length ?? 0), text = part.text?.slice(Math.max(0, from - offset), Math.min(end, to) - offset); if (text && to > offset && from < end) nodes.push({ ...part, text }); offset = end }
      }
      let offset = 0
      for (const token of tokens) {
        slice(offset, token.from)
        const link = noteInlineLinkContent({ referenceId: allocateReferenceId(), text: token.text, target: null })
        let markOffset = 0
        const first = run.find(part => { const start = markOffset; markOffset += part.text?.length ?? 0; return token.from >= start && token.from < markOffset })
        if (first?.marks?.length) link.marks = structuredClone(first.marks)
        nodes.push(link); remember(link); offset = token.to
      }
      slice(offset, run.reduce((sum, node) => sum + (node.text?.length ?? 0), 0))
      replacements.set(start, { count: run.length, nodes })
    })
    const children: JSONContent[] = []
    for (let i = 0; i < node.content.length;) {
      const replacement = replacements.get(i)
      if (replacement) { children.push(...replacement.nodes); i += replacement.count }
      else { const child = node.content[i++]!; visit(child); children.push(child) }
    }
    node.content = children
  }
  visit(next.content)
  return { note: next, pending }
}
/** A late lookup can change only its exact, still-unbound original occurrence. */
export function bindNoteWikiLink(note: NoteDocument, input: { referenceId: string; text: string; target: NoteLinkTarget }): NoteDocument {
  let changed = false
  function visit(node: JSONContent): JSONContent {
    if (node.type === 'noteLink' && node.attrs?.referenceId === input.referenceId && node.attrs.text === input.text && node.attrs.target === null && node.content?.map(child => child.text ?? '').join('') === `[[${input.text}]]`) {
      changed = true; return { ...node, attrs: { ...node.attrs, target: { ...input.target } } }
    }
    return node.content ? { ...node, content: node.content.map(visit) } : node
  }
  const content = visit(note.content)
  return changed ? { ...note, content } : note
}
/** Read-only occurrence evidence. Raw text has positions, never fabricated persistent IDs. */
export function indexNoteReferences(tree: ProseMirrorNode, unanchored?: (reference: Pick<IndexedNoteReference, 'target' | 'mode'>) => void): readonly IndexedNoteReference[] {
  const references: IndexedNoteReference[] = []
  type Owner = { blockId: string; start: number }
  function emit(owner: Owner | undefined, reference: Omit<IndexedNoteReference, 'blockId'>) {
    if (owner) references.push({ blockId: owner.blockId, ...reference })
    else unanchored?.({ target: reference.target, mode: reference.mode })
  }
  function visit(node: ProseMirrorNode, absolute: number, owner?: Owner, card?: Owner) {
    if (NOTE_BLOCK_TYPES.some(type => type === node.type.name) && typeof node.attrs.blockId !== 'string') owner = card
    if (typeof node.attrs.blockId === 'string') {
      owner = { blockId: node.attrs.blockId, start: absolute + 1 }
      if (node.type.name === 'noteCard') card = owner
    }
    if (node.type.name === 'blockReference') emit(owner, { mode: node.attrs.mode, occurrence: { kind: 'stored', referenceId: node.attrs.referenceId }, target: { kind: 'block', ...node.attrs.target } })
    if (node.type.name === 'noteInclude') emit(owner, { mode: 'embed', occurrence: { kind: 'stored', referenceId: node.attrs.referenceId }, target: { kind: 'page', noteId: node.attrs.noteId } })
    if (node.type.name === 'noteLink') {
      emit(owner, { mode: 'link', occurrence: { kind: 'stored', referenceId: node.attrs.referenceId }, target: node.attrs.target === null ? { kind: 'unbound', text: node.attrs.text } : { kind: node.attrs.target.blockId ? 'block' : 'page', ...node.attrs.target } })
      return
    }
    if (node.type.name === 'codeBlock') return
    if ((owner || unanchored) && node.inlineContent) {
      const children: JSONContent[] = []
      node.forEach(child => { children.push(child.toJSON()) })
      const offset = absolute + 1 - (owner?.start ?? 0)
      for (const token of noteWikiTextTokens(children)) emit(owner, { mode: 'link', target: { kind: 'unbound', text: token.text }, occurrence: { kind: 'text', from: offset + token.from, to: offset + token.to } })
    }
    node.forEach((child, offset) => visit(child, absolute + (node.type.name === 'doc' ? 0 : 1) + offset, owner, card))
  }
  visit(tree, 0)
  return references
}

import { closeHistory } from '@tiptap/pm/history'
import type { Slice } from '@tiptap/pm/model'
import { Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Step } from '@tiptap/pm/transform'
import { selectionToInsertionEnd, type Editor, type JSONContent } from '@tiptap/core'

export type { ComposerImagePreparation } from './composer-image-preparation.js'
import { draftDocument } from './composer-document.js'
import type { ComposerSuggestion } from './composer-completion.js'
import { pendingInsertion } from './composer-pending-insertion.js'
import { createImagePreviews, type ComposerImagePreparation } from './composer-image-preparation.js'

type ComposerInsertOptions = {
  separate?: boolean | 'attachment'; append?: boolean; focus?: boolean
  images?: readonly ComposerImagePreparation[]; imageSettlement?: Promise<void>
}
export type ComposerInsert = (
  resolve: () => string | null | Promise<string | null>,
  options?: ComposerInsertOptions
) => Promise<void>
export type ComposerInsertionHandle = {
  atFirstVisualLine?(): boolean
  /** Capture overlapping edits at the gesture's current selection before starting the upload. */
  pendingReplacement?(): Promise<void> | undefined
  /** A previous paste can finish saving while the user is composing new text. */
  compositionEnd?(): Promise<void> | undefined
  insert: ComposerInsert
  replace(value: string): void
  /** The editor owns both typed completions and explicit picks at the retained selection. */
  chooseSuggestion?(item: ComposerSuggestion): boolean
  replaceRange?(range: ComposerReplacement | null, value: string, separate?: boolean): boolean
}
type ComposerReplacement = { from: number; to: number; expected: string }
export type ComposerPasteImage = ((file: File, insert: ComposerInsert) => void) & { insertionScope?: string }

type EditTarget = 'draft' | 'preview'
type PeerEdit = (transaction: Transaction, appended: readonly Transaction[], target: EditTarget) => void
type Peer = { receive: PeerEdit; preview: () => boolean }
const editors = new Map<string, Map<Editor, Peer>>()

export function observeComposerEdits(scope: string, editor: Editor, receive: PeerEdit, preview: () => boolean) {
  const peers = editors.get(scope) ?? new Map<Editor, Peer>()
  editors.set(scope, peers)
  peers.set(editor, { receive, preview })
  return () => {
    peers.delete(editor)
    if (!peers.size) editors.delete(scope)
  }
}

export function publishComposerEdit(
  scope: string | undefined, editor: Editor, transaction: Transaction,
  appended: readonly Transaction[] = [], target: EditTarget = 'draft'
) {
  const peers = scope && editors.get(scope)
  if (!peers || peers.size < 2 || !peers.has(editor)) return
  for (const [peer, { receive }] of peers) if (peer !== editor) receive(transaction, appended, target)
}

function sameDocument(state: EditorState, doc: EditorState['doc']) {
  return state.doc.eq(state.schema.nodeFromJSON(doc.toJSON()))
}

// Reserve the order before starting IO. Two insertions can settle independently unless
// one would replace text needed to locate the other.
export function pendingComposerReplacement(editor: Editor, scope?: string): Promise<void> | undefined {
  const peers = scope && editors.get(scope)
  if (!peers || peers.size < 2) return
  const preview = peers.get(editor)?.preview()
  if (preview === undefined) return
  const prior: Promise<void>[] = []
  for (const [peer, view] of peers) {
    if (peer === editor || peer.isDestroyed || view.preview() !== preview) continue
    const replacements = pendingInsertion.overlapping(peer.state, editor.state.selection)
    if (replacements.length && sameDocument(peer.state, editor.state.doc)) prior.push(...replacements)
  }
  return prior.length ? Promise.all(prior).then(() => {}) : undefined
}

export function composerCompositionEnd(editor: Editor, scope?: string): Promise<void> | undefined {
  const peers = scope && editors.get(scope)
  const views = peers && peers.has(editor) ? peers.keys() : [editor]
  const pending: Promise<void>[] = []
  for (const view of views) {
    if (view.isDestroyed || !view.view.composing) continue
    const input = view.view.dom
    pending.push(new Promise<void>(resolve => {
      const finish = () => {
        input.removeEventListener('compositionend', finish)
        view.off('destroy', finish)
        resolve()
      }
      input.addEventListener('compositionend', finish)
      view.on('destroy', finish)
    }))
  }
  return pending.length ? Promise.all(pending).then(() => {}) : undefined
}

export function mapComposerEdit(state: EditorState, transaction: Transaction, appended: readonly Transaction[]) {
  const edit = state.tr.setMeta('addToHistory', false).setMeta('preventUpdate', true)
  if (pendingInsertion.isReset(transaction)) return pendingInsertion.reset(edit)
  if (!sameDocument(state, transaction.before)) return
  for (const source of [transaction, ...appended]) {
    for (const step of source.steps) edit.step(Step.fromJSON(state.schema, step.toJSON()))
  }
  return pendingInsertion.mapPeerEdit(transaction, edit)
}

/** An open document slice joins its edge paragraphs to the surrounding text, like a native paste. */
function replaceRange(state: EditorState, content: JSONContent, range: { from: number; to: number }, moveCaret = false) {
  const parsed = state.schema.nodeFromJSON(content)
  const slice = parsed.slice(1, parsed.content.size - 1)
  const transaction = state.tr.replaceRange(range.from, range.to, slice)
  if (moveCaret || state.selection.from === range.from && state.selection.to === range.to)
    selectionToInsertionEnd(transaction, transaction.steps.length - 1, -1)
  return transaction
}

// Newlines belong to the surrounding typing group, just like consecutive characters.
export function insertComposerLineBreak(editor: Editor): void {
  const { state, view } = editor
  view.dispatch(replaceRange(state, draftDocument('\n'), state.selection).scrollIntoView())
}

// An independent append during composition must survive Undo and leave typing at the IME caret.
export function appendComposerSuffix(editor: Editor, suffix: string): void {
  const { state, view } = editor
  // Whole paragraphs start outside the edited paragraph. Its undo bookmark stays on the original line.
  if (suffix.startsWith('\n')) {
    const blocks = state.schema.nodeFromJSON(draftDocument(suffix.slice(1))).content
    view.dispatch(state.tr.insert(state.doc.content.size, blocks).setMeta('addToHistory', false))
    return
  }
  const end = Selection.atEnd(state.doc)
  const tr = replaceRange(state, draftDocument(suffix), end)
  if (state.selection.eq(end)) tr.setSelection(TextSelection.create(tr.doc, end.from))
  view.dispatch(tr.setMeta('addToHistory', false))
}

function pastedText(text: string, rich?: Slice): string {
  const plain = text.replace(/\r\n?/g, '\n')
  const blocks = rich?.content
  // A browser may serialize the gap between paragraphs as an extra line break.
  // Only remove that gap when the entire rich selection explains the plain text.
  if (!blocks || blocks.childCount < 2 || !plain.includes('\n\n')) return plain
  if (blocks.textBetween(0, blocks.size, '\n\n', '\n') !== plain) return plain
  return blocks.textBetween(0, blocks.size, '\n', '\n')
}

export function pasteComposerText(editor: Editor, text: string, rich?: Slice): void {
  const content = draftDocument(pastedText(text, rich))
  const tr = replaceRange(editor.state, content, editor.state.selection, true)
  dispatchReplacement(editor, tr.setMeta('uiEvent', 'paste'))
}

export function replaceComposerRange(editor: Editor, content: JSONContent, range: { from: number; to: number } = editor.state.selection): void {
  dispatchReplacement(editor, replaceRange(editor.state, content, range, true))
}

/** Reuse an existing right space, including its caret stop, without consuming user-authored whitespace. */
export function replaceComposerChoice(editor: Editor, target: ComposerReplacement | null, value: string, separate: boolean): boolean {
  const { state } = editor
  const { from, to } = target ?? state.selection
  if (target && (from < 0 || to > state.doc.content.size || state.doc.textBetween(from, to, '\n', '\ufffc') !== target.expected)) return false
  const before = state.doc.textBetween(Math.max(0, from - 1), from, '\n', '\ufffc')
  const after = state.doc.textBetween(to, Math.min(state.doc.content.size, to + 1), '\n', '\ufffc')
  const prefix = !target && separate && before && !/\s/u.test(before) ? ' ' : ''
  const needsSeparator = separate && !/\s$/u.test(value)
  const suffix = needsSeparator && !/\s/u.test(after) ? ' ' : ''
  const tr = replaceRange(state, draftDocument(prefix + value + suffix), { from, to }, true)
  if (needsSeparator && after === ' ') tr.setSelection(TextSelection.create(tr.doc, tr.selection.head + 1))
  dispatchReplacement(editor, tr)
  return true
}

function dispatchReplacement(editor: Editor, tr: Transaction): void {
  // Keep explicit replacements (paste, completion, prompt expansion) separate from typing on either side.
  editor.view.dispatch(closeHistory(tr).scrollIntoView())
  editor.view.dispatch(closeHistory(editor.state.tr))
}

/** Whole-draft history selection is a synchronous, single undoable edit in the same editor. */
export function replaceComposerDraft(editor: Editor, content: JSONContent): void {
  const parsed = editor.schema.nodeFromJSON(content)
  const transaction = closeHistory(editor.state.tr).replaceWith(0, editor.state.doc.content.size, parsed.content)
  pendingInsertion.reset(transaction)
  selectionToInsertionEnd(transaction, transaction.steps.length - 1, -1)
  editor.view.dispatch(transaction.scrollIntoView())
  // A subsequent typed edit must not be grouped into this replacement either.
  editor.view.dispatch(closeHistory(editor.state.tr))
  editor.commands.focus()
}

/** Keep an async attachment anchored in the maintained editor's transaction history, not a draft copy. */
export async function insertComposerContent(
  editor: Editor,
  resolve: () => string | null | Promise<string | null>,
  parse: (value: string) => JSONContent,
  options: ComposerInsertOptions = {},
  history?: { state(): EditorState | undefined; update(state: EditorState, edit?: Transaction): void }
): Promise<void> {
  if (!editor.isEditable || editor.view.composing) throw new Error('The message editor is not accepting this attachment. Your draft was not changed.')
  const document = editor.view.dom.ownerDocument
  const focusOwner = document.activeElement
  const previews = createImagePreviews(editor, options.images ?? [])
  editor.view.dispatch(pendingInsertion.start(editor.state, previews, options.imageSettlement))
  try {
    const value = await resolve()
    if (!value) return
    if (editor.isDestroyed) throw new Error('The message editor closed before the attachment finished. The saved draft was not changed.')
    const original = history?.state()
    const parked = original && pendingInsertion.find(original, previews)
    const state = parked ? original : editor.state
    const pending = parked ?? pendingInsertion.find(state, previews)
    if (!pending) throw new Error('The original draft was replaced. The attachment was not added to the new draft.')
    if (!editor.isEditable || !parked && editor.view.composing) throw new Error('The message editor is not accepting this attachment. Your draft was not changed.')
    const range = options.append ? Selection.atEnd(state.doc) : pending
    const { from, to } = range
    const before = state.doc.textBetween(Math.max(0, from - 1), from, '\n', '\ufffc')
    const after = state.doc.textBetween(to, Math.min(state.doc.content.size, to + 1), '\n', '\ufffc')
    const prefix = options.separate && before && !/\s/u.test(before) ? ' ' : ''
    // Resolve the typing space against the live right edge, outside the image's upload span.
    const attachment = options.separate === 'attachment'
    const attachmentValue = attachment ? value.trimEnd() : value
    const reuseSpace = attachment && after === ' '
    const needsSpace = attachment ? !reuseSpace : options.separate && after && !/\s/u.test(after) && !/\s$/u.test(value)
    const content = parse(prefix + attachmentValue + (needsSpace ? ' ' : ''))
    const edit = closeHistory(pendingInsertion.finish(replaceRange(state, content, range), previews, pending.order))
    // Continuing to type before that space would extend a plain @path and break its image.
    if (reuseSpace && state.selection.from === from && state.selection.to === to)
      edit.setSelection(TextSelection.create(edit.doc, edit.selection.head + 1))
    if (parked) {
      const next = state.apply(edit)
      history!.update(next.apply(closeHistory(next.tr)), edit)
    } else {
      editor.view.dispatch(edit.scrollIntoView())
      editor.view.dispatch(closeHistory(editor.state.tr))
      if (options.focus !== false && (document.activeElement === focusOwner || editor.isFocused)) editor.commands.focus()
    }
  } finally {
    for (const tile of previews) tile.dispose()
    if (!editor.isDestroyed) {
      const original = history?.state()
      if (original && pendingInsertion.find(original, previews)) history!.update(original.apply(pendingInsertion.finish(original.tr, previews)))
      else if (pendingInsertion.find(editor.state, previews)) editor.view.dispatch(pendingInsertion.finish(editor.state.tr, previews))
    }
  }
}

export type ComposerDropFiles = (files: readonly File[], insert: ComposerInsert) => void

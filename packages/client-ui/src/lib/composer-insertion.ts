import { closeHistory } from '@tiptap/pm/history'
import { Selection, type EditorState } from '@tiptap/pm/state'
import { selectionToInsertionEnd, type Editor, type JSONContent } from '@tiptap/core'

export type { ComposerImagePreparation } from './composer-image-preparation.js'
import { pendingInsertion } from './composer-pending-insertion.js'
import { createImagePreviews, type ComposerImagePreparation } from './composer-image-preparation.js'

type ComposerInsertOptions = { separate?: boolean; append?: boolean; focus?: boolean; images?: readonly ComposerImagePreparation[] }
export type ComposerInsert = (
  resolve: () => string | null | Promise<string | null>,
  options?: ComposerInsertOptions
) => Promise<void>
export type ComposerInsertionHandle = {
  atFirstVisualLine?(): boolean
  /** A previous paste can finish saving while the user is composing new text. */
  compositionEnd?(): Promise<void> | undefined
  insert: ComposerInsert
  replace(value: string): void
  /** Replace a confirmed original editor range; returns false if that exact text no longer exists. */
  replaceRange?(range: { from: number; to: number; expected: string }, value: string): boolean
}
export type ComposerPasteImage = (file: File, insert: ComposerInsert) => void

/** An open document slice joins its edge paragraphs to the surrounding text, like a native paste. */
function replaceRange(state: EditorState, content: JSONContent, range: { from: number; to: number }) {
  const parsed = state.schema.nodeFromJSON(content)
  const slice = parsed.slice(1, parsed.content.size - 1)
  const transaction = state.tr.replaceRange(range.from, range.to, slice)
  if (state.selection.from === range.from && state.selection.to === range.to)
    selectionToInsertionEnd(transaction, transaction.steps.length - 1, -1)
  return transaction
}

export function replaceComposerRange(editor: Editor, content: JSONContent, range: { from: number; to: number } = editor.state.selection): void {
  editor.view.dispatch(replaceRange(editor.state, content, range).scrollIntoView())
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
  history?: { state(): EditorState | undefined; update(state: EditorState): void }
): Promise<void> {
  if (!editor.isEditable || editor.view.composing) throw new Error('The message editor is not accepting this attachment. Your draft was not changed.')
  const document = editor.view.dom.ownerDocument
  const focusOwner = document.activeElement
  const previews = createImagePreviews(editor, options.images ?? [])
  editor.view.dispatch(pendingInsertion.start(editor.state, previews))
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
    const suffix = options.separate && after && !/\s/u.test(after) && !/\s$/u.test(value) ? ' ' : ''
    const edit = closeHistory(pendingInsertion.finish(replaceRange(state, parse(prefix + value + suffix), range), previews))
    if (parked) {
      const next = state.apply(edit)
      history!.update(next.apply(closeHistory(next.tr)))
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

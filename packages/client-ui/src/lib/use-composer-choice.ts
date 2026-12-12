import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ComposerCaret, ComposerCompletionRange, ComposerSuggestion, ComposerSuggestionKind } from './composer-completion.js'
import type { ComposerInsertionHandle } from './composer-insertion.js'
import { presentError } from './error-presentation.js'

type Request = { item: ComposerSuggestion; target: ComposerCompletionRange | null }
type Input = {
  insertion: RefObject<ComposerInsertionHandle | null>
  scope: string | undefined
  active: boolean
  value: string
  caret: ComposerCaret | null
  suggestions: readonly ComposerSuggestion[]
  focusEditor(): void
  onSelectSuggestion: ((text: string, kind: ComposerSuggestionKind, item: ComposerSuggestion) => string | void) | undefined
  onSuggestionApplied: ((item: ComposerSuggestion, applied: boolean) => void) | undefined
  onChoiceBlockedChange: ((blocked: boolean) => void) | undefined
}

/** Only an explicit choice can hold submission. A lookup never submits, including on late success. */
export function useComposerChoice({ insertion, scope, active, value, caret, suggestions, focusEditor,
  onSelectSuggestion, onSuggestionApplied, onChoiceBlockedChange }: Input) {
  const current = useRef<Request | null>(null)
  const [state, setState] = useState<{ pending: boolean; feedback: string } | null>(null)
  const blocked = state !== null
  function cancel() {
    current.current = null
    setState(null)
  }
  useLayoutEffect(() => {
    setState(null)
    return () => { current.current = null }
  }, [scope, active, value, caret])
  useLayoutEffect(() => {
    if (!blocked || !onChoiceBlockedChange) return
    onChoiceBlockedChange(true)
    return () => onChoiceBlockedChange(false)
  }, [blocked, onChoiceBlockedChange])
  useLayoutEffect(() => {
    const selected = current.current
    // A toolbar closes on selection. A typed candidate must still belong to its original list.
    if (selected?.target && !suggestions.some(item => !item.unavailableReason &&
      (item === selected.item || (selected.item.id && item.id === selected.item.id)))) cancel()
  }, [suggestions])

  function choose(item: ComposerSuggestion, target: ComposerCompletionRange | null): boolean {
    if (!active || item.unavailableReason || current.current) return false
    const commit = (text: string) => {
      const replacement = target ? onSelectSuggestion?.(item.text, target.kind, item) ?? text : text
      const applied = insertion.current?.replaceRange?.(target, replacement, !item.keepOpen) ?? false
      onSuggestionApplied?.(item, applied)
      if (applied && !item.resolveInsertText) focusEditor()
      return applied
    }
    if (!item.resolveInsertText) {
      if (blocked) cancel()
      return commit(item.insertText ?? item.text)
    }
    const request = { item, target }
    current.current = request
    focusEditor()
    setState({ pending: true, feedback: 'Preparing reference… ' + (item.label ?? item.text) })
    void item.resolveInsertText().then(text => {
      if (current.current !== request) return
      cancel()
      commit(text)
    }, error => {
      if (current.current !== request) return
      current.current = null
      setState({ pending: false, feedback: presentError(error) + ' Select the item again to retry.' })
    })
    return true
  }
  return { choose, blocked, cancel, ...state }
}

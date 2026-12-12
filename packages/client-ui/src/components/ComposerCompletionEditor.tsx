import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { DismissableLayer } from '@radix-ui/react-dismissable-layer'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { useClientUiPlatform } from '../platform.js'
import { InlineComposer, type InlineComposerProps } from './InlineComposer.js'
import type { ComposerInsertionHandle } from '../lib/composer-insertion.js'
import { resolveComposerInputConfig, type ComposerInputConfig } from '../lib/composer-input-config.js'
import { completionAtCaret, groupComposerSuggestions, hasExplicitComposerTrigger, matchingComposerSuggestions, type ComposerCaret, type ComposerCompletionQuery, type ComposerSuggestion, type ComposerSuggestionKind } from '../lib/composer-completion.js'
import { presentError } from '../lib/error-presentation.js'
import { composerKeywordAtCaret } from '../lib/composer-keywords.js'
import { matchComposerShortcut } from '../lib/composer-keyboard.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { composerChoiceReadingProps } from '../lib/composer-choice-reading.js'
import { useModalOverlayContainer } from './Modal.js'

export type ComposerCompletionProps = {
  completionConfig?: ComposerInputConfig
  completionScope?: string
  commands?: ComposerSuggestion[]
  skills?: ComposerSuggestion[]
  references?: readonly ComposerSuggestion[]
  materials?: readonly ComposerSuggestion[]
  promptKeywords?: ComposerSuggestion[]
  onCompletionQuery?: (query: ComposerCompletionQuery | null) => void
  completionFeedback?: ReactNode
  suggestionListLabel?: string
  onSelectSuggestion?: (text: string, kind: ComposerSuggestionKind, selected: ComposerSuggestion) => string | void
  onSuggestionApplied?: (selected: ComposerSuggestion, replaced: boolean) => void
}
export type ComposerCompletionEditorProps = Omit<InlineComposerProps, 'onKeyDown' | 'keywords'> & ComposerCompletionProps & {
  onKeyDown(event: KeyboardEvent, caret: number, selectionEmpty: boolean, suggestionsOpen: boolean): void
}

const noSuggestions: ComposerSuggestion[] = []

/** Shared editor completion; clients own discovery, the original editor owns selection and Undo. */
export function ComposerCompletionEditor({ completionConfig, completionScope, commands = noSuggestions, skills = noSuggestions, references = noSuggestions, materials = noSuggestions, promptKeywords = noSuggestions,
  onCompletionQuery, completionFeedback, suggestionListLabel, onSelectSuggestion, onSuggestionApplied, insertionRef, onKeyDown, onSelectionChange, ...editorProps }: ComposerCompletionEditorProps) {
  const platform = useClientUiPlatform()
  const overlayContainer = useModalOverlayContainer(platform.overlayContainer())
  const config = resolveComposerInputConfig(completionConfig)
  const [caret, setCaret] = useState<ComposerCaret | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const shell = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const insertion = useRef<ComposerInsertionHandle | null>(null)
  const editorHandle = useCallback((handle: ComposerInsertionHandle | null) => {
    insertion.current = handle
    if (typeof insertionRef === 'function') insertionRef(handle)
    else if (insertionRef) insertionRef.current = handle
  }, [insertionRef])
  const range = completionAtCaret(caret, config)
  const sources = { command: commands, skill: skills, reference: references, material: materials, keyword: promptKeywords }
  const source = range ? sources[range.kind] : noSuggestions
  const queryKey = range ? `${range.kind}:${range.from}:${range.to}:${range.expected}` : ''
  const enabled = !editorProps.disabled && editorProps.active !== false && dismissed !== queryKey
  const kind = enabled ? range?.kind : undefined
  const query = range?.query ?? ''
  const suggestions = useMemo(() => kind ? matchingComposerSuggestions(source, { kind, query }) : noSuggestions, [source, kind, query])
  // Capture the selected identity, not an index. An old request must never edit a later draft.
  const resolving = useRef<{ item: ComposerSuggestion } | null>(null)
  const [choiceFeedback, setChoiceFeedback] = useState<string | null>(null)
  function cancelChoice() {
    resolving.current = null
    setChoiceFeedback(null)
  }
  useLayoutEffect(() => {
    setChoiceFeedback(null)
    return () => { resolving.current = null }
  }, [completionScope, queryKey, enabled, editorProps.value])
  useLayoutEffect(() => {
    const selected = resolving.current?.item
    if (selected && !suggestions.some(item => !item.unavailableReason &&
      (item === selected || (selected.id && item.id === selected.id)))) cancelChoice()
  }, [suggestions])
  const keywordNames = useMemo(() => config.keywords ? promptKeywords.map(item => item.text) : [], [config.keywords, promptKeywords])
  const queryKind = kind && (kind !== 'keyword' || suggestions.length) ? kind : null
  const queryText = queryKind ? query : ''
  const open = Boolean(queryKind && (suggestions.length || completionFeedback))
  useLayoutEffect(() => {
    const anchor = shell.current?.closest<HTMLElement>('.composer, [data-completion-anchor]') ?? shell.current, floating = panel.current
    if (!open || !anchor || !floating) return
    let current = true
    const update = async () => {
      const result = await computePosition(anchor, floating, { strategy: 'fixed', placement: 'top-start',
        middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 }), size({ padding: 8, apply({ availableHeight, availableWidth, rects }) {
          floating.style.setProperty('--composer-completion-available-height', `${Math.max(0, availableHeight)}px`)
          Object.assign(floating.style, { maxWidth: `${Math.max(0, availableWidth)}px`, width: `${Math.min(560, rects.reference.width, Math.max(0, availableWidth))}px` })
        } })] })
      if (current) Object.assign(floating.style, { left: `${result.x}px`, top: `${result.y}px`, visibility: 'visible' })
    }
    const stop = autoUpdate(anchor, floating, () => { void update() })
    return () => { current = false; stop() }
  }, [open, platform.ownerDocument, overlayContainer])
  useEffect(() => { onCompletionQuery?.(queryKind ? { kind: queryKind, query: queryText } : null) }, [onCompletionQuery, queryKind, queryText])
  function selectionChanged(next: ComposerCaret): void {
    setCaret(previous => previous && previous.from === next.from && previous.to === next.to && previous.before === next.before && previous.after === next.after && previous.composing === next.composing ? previous : next)
    onSelectionChange?.(next)
  }
  function focusEditor(): void { shell.current?.querySelector<HTMLElement>('[role="textbox"]')?.focus() }
  function apply(item: ComposerSuggestion, targetRange: NonNullable<typeof range>, resolved?: string): boolean {
    // `item` is the selected original object, even when names and labels are identical.
    const replacement = onSelectSuggestion?.(item.text, targetRange.kind, item) ?? resolved ?? item.insertText ?? item.text
    const suffix = item.keepOpen || /\s$/u.test(replacement) ? '' : ' '
    const replaced = insertion.current?.replaceRange?.(targetRange, replacement + suffix) ?? false
    onSuggestionApplied?.(item, replaced)
    if (replaced) { setDismissed(null); focusEditor() }
    return replaced
  }
  function choose(item: ComposerSuggestion, targetRange = range): boolean {
    if (!targetRange || resolving.current) return false
    if (!item.resolveInsertText) return apply(item, targetRange)
    const request = { item }
    resolving.current = request
    setChoiceFeedback('Preparing reference…')
    void item.resolveInsertText().then(text => {
      if (resolving.current !== request) return
      cancelChoice()
      apply(item, targetRange, text)
    }, error => {
      if (resolving.current !== request) return
      resolving.current = null
      setChoiceFeedback(presentError(error) + ' Select the item again to retry.')
    })
    return true
  }
  function dismiss() {
    cancelChoice()
    setDismissed(queryKey)
  }
  function suggestionKeyDown(event: KeyboardEvent | ReactKeyboardEvent): boolean {
    if (!open || isImeOwnedKeyboardEvent(event) || event.metaKey || event.ctrlKey || event.altKey) return false
    const referenceTab = (queryKind === 'reference' || queryKind === 'material') && event.key === 'Tab'
    if (event.shiftKey && !referenceTab) return false
    const shortcut = matchComposerShortcut(event)
    if (shortcut === 'message-tool.dismiss-suggestions') {
      event.preventDefault(); dismiss(); focusEditor(); return true
    }
    // A second confirmation while the first lookup is pending must not send the unfinished token.
    if (resolving.current && shortcut === 'message-tool.send') { event.preventDefault(); return true }
    const horizontalKey = event.key === 'ArrowLeft' || event.key === 'ArrowRight'
    if (shortcut !== 'message-tool.next' && shortcut !== 'message-tool.previous' && shortcut !== 'message-tool.send' && !horizontalKey && !referenceTab) return false
    const buttons = [...(panel.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? [])]
    if (!buttons.length) return false
    const current = buttons.indexOf(panel.current?.ownerDocument.activeElement as HTMLButtonElement)
    const horizontal = current >= 0 && horizontalKey
    if (horizontalKey && !horizontal) return false
    if (shortcut === 'message-tool.send') {
      if (current < 0) return false
      event.preventDefault(); buttons[current]!.click(); return true
    }
    event.preventDefault()
    if (referenceTab && buttons.length === 1 && !event.shiftKey) {
      buttons[0]!.click()
      return true
    }
    const forward = referenceTab ? !event.shiftKey : horizontal ? event.key === 'ArrowRight' : shortcut === 'message-tool.next'
    let next = current < 0 ? (forward ? 0 : buttons.length - 1)
      : (current + (forward ? 1 : -1) + buttons.length) % buttons.length
    if (current >= 0 && !horizontal && !referenceTab) {
      // Follow rendered rows across groups; CSS alone owns the column count.
      const rects = buttons.map(button => button.getBoundingClientRect()), origin = rects[current]!
      const rows = rects.map((rect, index) => ({ rect, index })).filter(({ rect }) =>
        forward ? rect.top > origin.top + 1 : rect.top < origin.top - 1)
      if (rows.length) {
        const row = forward ? Math.min(...rows.map(({ rect }) => rect.top)) : Math.max(...rows.map(({ rect }) => rect.top))
        const column = origin.left + origin.width / 2
        next = rows.filter(({ rect }) => Math.abs(rect.top - row) < 1)
          .sort((a, b) => Math.abs(a.rect.left + a.rect.width / 2 - column) - Math.abs(b.rect.left + b.rect.width / 2 - column))[0]!.index
      } else if (origin.height > 0) next = current
    }
    buttons[next]!.focus({ preventScroll: true })
    const list = panel.current?.querySelector<HTMLElement>('.composer__suggestions')
    if (list) {
      const bounds = list.getBoundingClientRect(), target = buttons[next]!.getBoundingClientRect()
      const heading = buttons[next]!.closest('.composer__suggestion-group')?.querySelector('h4')?.getBoundingClientRect().height ?? 0
      if (target.top < bounds.top + heading) list.scrollTop += target.top - bounds.top - heading
      else if (target.bottom > bounds.bottom) list.scrollTop += target.bottom - bounds.bottom
    }
    return true
  }
  const groups = useMemo(() => groupComposerSuggestions(suggestions), [suggestions])
  return <div ref={shell} className="composer-completion-editor" data-completion-open={open || undefined}>
    <InlineComposer {...editorProps} onActivateLink={platform.activateComposerLink} previewLinks completionConfig={config} insertionRef={editorHandle} onSelectionChange={selectionChanged}
      onValueChange={value => {
        // Escape dismisses this draft's query, not a later edit at the same position.
        if (dismissed !== null) setDismissed(null)
        editorProps.onValueChange(value)
      }}
      keywords={keywordNames}
      onKeyDown={(event, position, empty) => {
        if (empty && suggestionKeyDown(event)) return
        if (empty && config.keywords && caret && !caret.composing && matchComposerShortcut(event) === 'message-tool.expand-prompt' && !hasExplicitComposerTrigger(caret.before, caret.before.length, config)) {
          const keyword = composerKeywordAtCaret(caret.before + (caret.after ?? ''), caret.before.length, keywordNames)
          const original = promptKeywords.find(item => item.text === keyword)
          const keywordRange = keyword ? { kind: 'keyword' as const, query: keyword, expected: keyword, from: caret.from - keyword.length, to: caret.to } : null
          if (original && choose(original, keywordRange)) { event.preventDefault(); return }
        }
        onKeyDown(event, position, empty, suggestions.length > 0)
      }} />
    {open && overlayContainer ? createPortal(<DismissableLayer asChild
      onFocusOutside={event => event.preventDefault()}
      onPointerDownOutside={event => { if (shell.current?.contains(event.target as Node)) event.preventDefault() }}
      onEscapeKeyDown={event => { event.preventDefault(); if (!isImeOwnedKeyboardEvent(event)) { dismiss(); focusEditor() } }}
      onDismiss={dismiss}><div ref={panel} data-state="open" className="composer-completion-popover" style={{ position: 'fixed', visibility: 'hidden' }}>
    {suggestions.length ? <div className="composer__suggestions" role="listbox" aria-label={suggestionListLabel ?? `Agent ${range!.kind}`} onKeyDown={suggestionKeyDown}>
      {[...groups].map(([group, items]) => {
        const options = items.map((item, index) => <button type="button" role="option" aria-selected="false" key={item.id ?? `${group}:${index}:${item.text}`}
          disabled={Boolean(item.unavailableReason)} data-accessory={item.accessory ? '' : undefined}
          {...composerChoiceReadingProps([item.label ?? item.text, item.contextLabel, item.unavailableReason ?? item.description].filter(Boolean).join('\n'))}
          onClick={() => choose(item)}>{item.icon ? <span className="composer__suggestion-icon">{item.icon}</span> : null}
          <span className="composer__suggestion-label" data-choice-reading=""><span>{item.label ?? item.text}{item.contextLabel
            ? <span className="composer__suggestion-context"> · {item.contextLabel}</span> : null}</span></span>
          {item.accessory ? <span className="composer__suggestion-accessory">{item.accessory}</span> : null}
          {item.unavailableReason || item.description ? <small data-choice-reading=""><span>{item.unavailableReason ?? item.description}</span></small> : null}</button>)
        const label = group || ({ command: 'Commands', skill: 'Skills', reference: 'Mentions', material: 'References', keyword: 'Prompts' }[range!.kind])
        return <div className="composer__suggestion-group" role="group" aria-label={label} key={group}
          data-completion-layout={items.length > 0 && items.every(item => item.layout === 'list') ? 'list' : undefined}>{groups.size > 1 ? <h4>{label}<span>{items.length}</span></h4> : null}{options}</div>
      })}
    </div> : null}
    {choiceFeedback ? <div className="composer__suggestion-feedback" role="status">{choiceFeedback}</div> : null}
    {completionFeedback ? <div className="composer__suggestion-feedback" role="status">{completionFeedback}</div> : null}
    </div></DismissableLayer>, overlayContainer) : null}
  </div>
}

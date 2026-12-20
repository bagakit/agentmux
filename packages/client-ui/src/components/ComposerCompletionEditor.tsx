import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { DismissableLayer } from '@radix-ui/react-dismissable-layer'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { useClientUiPlatform } from '../platform.js'
import { InlineComposer, type InlineComposerProps } from './InlineComposer.js'
import type { ComposerInsertionHandle } from '../lib/composer-insertion.js'
import { resolveComposerInputConfig, type ComposerInputConfig } from '../lib/composer-input-config.js'
import { completionAtCaret, groupComposerSuggestions, hasExplicitComposerTrigger, matchingComposerSuggestions, type ComposerCaret, type ComposerCompletionQuery, type ComposerSuggestion, type ComposerSuggestionKind } from '../lib/composer-completion.js'
import { useComposerChoice } from '../lib/use-composer-choice.js'
import { composerKeywordAtCaret } from '../lib/composer-keywords.js'
import { matchComposerShortcut } from '../lib/composer-keyboard.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { choiceIndex } from '../lib/choice-focus.js'
import { composerChoiceReadingProps } from '../lib/composer-choice-reading.js'
import { useModalOverlayContainer } from './Modal.js'

export type ComposerCompletionProps = {
  completionConfig?: ComposerInputConfig
  completionScope?: string
  onChoiceBlockedChange?: (blocked: boolean) => void
  commands?: ComposerSuggestion[]
  skills?: ComposerSuggestion[]
  references?: readonly ComposerSuggestion[]
  /** Hosts with paged results own filtering. A page is valid only for its original query. */
  materials?: readonly ComposerSuggestion[] | {
    query: string | null
    items: readonly ComposerSuggestion[]
    controls: ReactNode
    listKey: string
  }
  promptKeywords?: ComposerSuggestion[]
  onCompletionQuery?: (query: ComposerCompletionQuery | null) => void
  completionFeedback?: ReactNode
  suggestionListLabel?: string
  onSelectSuggestion?: (text: string, kind: ComposerSuggestionKind, selected: ComposerSuggestion) => string | void
  onSuggestionApplied?: (selected: ComposerSuggestion, replaced: boolean) => void
}
export type ComposerCompletionEditorProps = Omit<InlineComposerProps, 'onKeyDown' | 'keywords'> & ComposerCompletionProps & {
  /** Let a native editor retain its selection, IME and Undo while sharing choice UI and keys. */
  renderEditor?: (bindings: {
    onSelectionChange(caret: ComposerCaret): void
    onValueChange(value: string): void
    onKeyDown: InlineComposerProps['onKeyDown']
    insertionRef(handle: ComposerInsertionHandle | null): void
  }) => ReactNode
  /** An adjacent action row belongs to the input even when rendered outside its border. */
  completionFooter?: RefObject<HTMLElement | null>
  onKeyDown(event: KeyboardEvent, caret: number, selectionEmpty: boolean, suggestionsOpen: boolean): void
}

const noSuggestions: ComposerSuggestion[] = []

/** Shared editor completion; clients own discovery, the original editor owns selection and Undo. */
export function ComposerCompletionEditor({ renderEditor, completionFooter, completionConfig, completionScope, onChoiceBlockedChange, commands = noSuggestions, skills = noSuggestions, references = noSuggestions, materials = noSuggestions, promptKeywords = noSuggestions,
  onCompletionQuery, completionFeedback, suggestionListLabel, onSelectSuggestion, onSuggestionApplied, insertionRef, onKeyDown, onSelectionChange, ...editorProps }: ComposerCompletionEditorProps) {
  const platform = useClientUiPlatform()
  const overlayContainer = useModalOverlayContainer(platform.overlayContainer())
  const config = resolveComposerInputConfig(completionConfig)
  const browsing = editorProps.historyNavigation === 'browsing'
  const [selection, setSelection] = useState<(ComposerCaret & { preview: boolean }) | null>(null)
  // The host leaves history before the editor restores its selection. Never query the outgoing preview.
  const [selectionScope, setSelectionScope] = useState(completionScope)
  const caret = browsing || selection?.preview || selectionScope !== completionScope ? null : selection
  const materialDraft = useRef<string | undefined>(undefined)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const shell = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const insertion = useRef<ComposerInsertionHandle | null>(null)
  const range = completionAtCaret(caret, config)
  useLayoutEffect(() => {
    if (selectionScope !== completionScope && materialDraft.current === editorProps.value && !browsing && !renderEditor)
      setSelectionScope(completionScope)
    materialDraft.current = range?.kind === 'material' ? editorProps.value : undefined
  }, [completionScope, selectionScope, editorProps.value, range?.kind, browsing, renderEditor])
  const sources = { command: commands, skill: skills, reference: references, material: 'items' in materials ? noSuggestions : materials, keyword: promptKeywords }
  const source = range ? sources[range.kind] : noSuggestions
  const queryKey = range ? `${range.kind}:${range.from}:${range.to}:${range.expected}` : ''
  const enabled = !editorProps.disabled && editorProps.active !== false && dismissed !== queryKey
  const kind = enabled ? range?.kind : undefined
  const query = range?.query ?? ''
  const page = kind === 'material' && 'items' in materials ? materials : null
  // Retain matching row instances during a query change, but never accept a choice from the old page.
  const refreshing = !!page && page.query !== query
  const suggestions = useMemo(() => page?.items ?? (kind ? matchingComposerSuggestions(source, { kind, query }) : noSuggestions),
    [page?.items, source, kind, query])
  const choice = useComposerChoice({
    insertion, focusEditor, scope: completionScope, active: editorProps.active !== false && !editorProps.disabled,
    value: editorProps.value, caret: selection, suggestions, onSelectSuggestion, onSuggestionApplied, onChoiceBlockedChange
  })
  const pick = useRef(choice.choose)
  useLayoutEffect(() => { pick.current = choice.choose })
  const editorHandle = useCallback((handle: ComposerInsertionHandle | null) => {
    insertion.current = handle
    const exposed = handle && { ...handle, chooseSuggestion: (item: ComposerSuggestion) => pick.current(item, null) }
    if (typeof insertionRef === 'function') insertionRef(exposed)
    else if (insertionRef) insertionRef.current = exposed
  }, [insertionRef])
  const keywordNames = useMemo(() => config.keywords && !browsing ? promptKeywords.map(item => item.text) : [], [config.keywords, browsing, promptKeywords])
  const queryKind = kind && (kind !== 'keyword' || suggestions.length) ? kind : null
  const queryText = queryKind ? query : ''
  const open = Boolean(choice.feedback || queryKind && (page || suggestions.length || completionFeedback))
  const maxWidth = kind === 'material' ? 680 : 560
  useLayoutEffect(() => {
    const anchor = shell.current?.closest<HTMLElement>('.composer, [data-completion-anchor]') ?? shell.current, floating = panel.current
    if (!open || !anchor || !floating) return
    let current = true
    const update = async () => {
      const result = await computePosition(anchor, floating, { strategy: 'fixed', placement: 'top-start',
        middleware: [offset(({ placement }) => {
          const footer = completionFooter?.current
          return footer && placement.startsWith('bottom')
            ? 6 + Math.max(0, footer.getBoundingClientRect().bottom - anchor.getBoundingClientRect().bottom) : 6
        }), flip({ padding: 8 }), shift({ padding: 8 }), size({ padding: 8, apply({ availableHeight, availableWidth, rects }) {
          floating.style.setProperty('--composer-completion-available-height', `${Math.max(0, availableHeight)}px`)
          Object.assign(floating.style, { maxWidth: `${Math.max(0, availableWidth)}px`, width: `${Math.min(maxWidth, rects.reference.width, Math.max(0, availableWidth))}px` })
        } })] })
      if (current) Object.assign(floating.style, { left: `${result.x}px`, top: `${result.y}px`, visibility: 'visible' })
    }
    const stop = autoUpdate(anchor, floating, () => { void update() })
    return () => { current = false; stop() }
  }, [open, platform.ownerDocument, overlayContainer, maxWidth, completionFooter])
  useLayoutEffect(() => {
    const list = panel.current?.querySelector<HTMLElement>('.composer__suggestions')
    if (list) list.scrollTop = 0
  }, [page?.listKey, query])
  useEffect(() => { onCompletionQuery?.(queryKind ? { kind: queryKind, query: queryText } : null) }, [onCompletionQuery, queryKind, queryText])
  function selectionChanged(next: ComposerCaret): void {
    setSelectionScope(completionScope)
    setSelection(previous => previous && previous.preview === browsing &&
      previous.from === next.from && previous.to === next.to && previous.before === next.before &&
      previous.after === next.after && previous.composing === next.composing ? previous : { ...next, preview: browsing })
    onSelectionChange?.(next)
  }
  function focusEditor(): void { shell.current?.querySelector<HTMLElement>('[role="textbox"], textarea')?.focus() }
  function navigate(open: () => void) {
    if (choice.pending) return
    choice.cancel()
    focusEditor()
    open()
  }
  function choose(item: ComposerSuggestion, targetRange = range): boolean {
    if (item.navigate && targetRange) { navigate(item.navigate); return true }
    return !!targetRange && choice.choose(item, targetRange)
  }
  function dismiss() {
    choice.cancel()
    setDismissed(queryKey)
  }
  function suggestionKeyDown(event: KeyboardEvent | ReactKeyboardEvent): boolean {
    if (!open || isImeOwnedKeyboardEvent(event) || event.metaKey || event.ctrlKey || event.altKey) return false
    const shortcut = matchComposerShortcut(event)
    const referenceTab = (queryKind === 'reference' || queryKind === 'material') && event.key === 'Tab'
    if (event.shiftKey && !referenceTab) return false
    if (shortcut === 'message-tool.dismiss-suggestions') {
      event.preventDefault(); dismiss(); focusEditor(); return true
    }
    const horizontalKey = event.key === 'ArrowLeft' || event.key === 'ArrowRight'
    if (shortcut !== 'message-tool.next' && shortcut !== 'message-tool.previous' && shortcut !== 'message-tool.send' && !horizontalKey && !referenceTab) return false
    const buttons = [...(panel.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? [])]
    const current = buttons.indexOf(panel.current?.ownerDocument.activeElement as HTMLButtonElement)
    if (page && shortcut === 'message-tool.previous' && (current === 0 || !buttons.length)) {
      const filter = panel.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
      if (filter) { event.preventDefault(); filter.focus({ preventScroll: true }); return true }
    }
    if (!buttons.length) return false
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
    const next = choiceIndex(buttons, current, forward, !horizontal && !referenceTab)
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
  const bindings = {
    insertionRef: editorHandle,
    onSelectionChange: selectionChanged,
    onValueChange(value: string) {
      // Escape dismisses this draft's query, not a later edit at the same position.
      if (dismissed !== null) setDismissed(null)
      editorProps.onValueChange(value)
    },
    onKeyDown(event: KeyboardEvent, position: number, empty: boolean) {
      // The host decides which keys submit. Plain Enter still edits the Launcher.
      if ((empty || choice.blocked) && suggestionKeyDown(event)) return
      if (empty && config.keywords && caret && !caret.composing && matchComposerShortcut(event) === 'message-tool.expand-prompt' && !hasExplicitComposerTrigger(caret.before, caret.before.length, config)) {
        const keyword = composerKeywordAtCaret(caret.before + (caret.after ?? ''), caret.before.length, keywordNames)
        const original = promptKeywords.find(item => item.text === keyword)
        const keywordRange = keyword ? { kind: 'keyword' as const, query: keyword, expected: keyword, from: caret.from - keyword.length, to: caret.to } : null
        if (original && choose(original, keywordRange)) { event.preventDefault(); return }
      }
      onKeyDown(event, position, empty, open)
    }
  }
  return <div ref={shell} className="composer-completion-editor" data-completion-open={open || undefined}>
    {renderEditor ? renderEditor(bindings) : <InlineComposer {...editorProps} onActivateLink={platform.activateComposerLink} previewLinks
      completionConfig={config} keywords={keywordNames} {...bindings} />}
    {open && overlayContainer ? createPortal(<DismissableLayer asChild
      onFocusOutside={event => event.preventDefault()}
      onPointerDownOutside={event => {
        const target = event.detail.originalEvent.target as Element
        if (shell.current?.contains(target) || choice.blocked && target.closest(':disabled')) event.preventDefault()
      }}
      onEscapeKeyDown={event => { event.preventDefault(); if (!isImeOwnedKeyboardEvent(event)) { dismiss(); focusEditor() } }}
      onDismiss={dismiss}><div ref={panel} data-state="open" data-kind={kind} className="composer-completion-popover" style={{ position: 'fixed', visibility: 'hidden' }}>
    {!choice.pending && page?.controls ? <div className="composer__result-controls"
      onKeyDown={event => { if (event.key === 'ArrowDown') suggestionKeyDown(event) }}>{page.controls}</div> : null}
    {!choice.pending && suggestions.length ? <div className="composer__suggestions" role="listbox" aria-label={suggestionListLabel ?? `Agent ${range!.kind}`} onKeyDown={suggestionKeyDown}>
      {[...groups].map(([group, items]) => {
        const options = items.map((item, index) => {
          const related = item.related
          const option = <button type="button" role="option" aria-selected="false" key={item.id ?? `${group}:${index}:${item.text}`}
            disabled={refreshing || Boolean(item.unavailableReason)} data-accessory={item.accessory ? '' : undefined}
            {...composerChoiceReadingProps([item.label ?? item.text, item.contextLabel, item.unavailableReason ?? item.description].filter(Boolean).join('\n'))}
            onClick={() => choose(item)}>{item.icon ? <span className="composer__suggestion-icon">{item.icon}</span> : null}
            <span className="composer__suggestion-label" data-choice-reading=""><span>{item.label ?? item.text}{item.contextLabel
              ? <span className="composer__suggestion-context"> · {item.contextLabel}</span> : null}</span></span>
            {item.accessory ? <span className="composer__suggestion-accessory">{item.accessory}</span> : null}
            {item.unavailableReason || item.description ? <small data-choice-reading=""><span>{item.unavailableReason ?? item.description}</span></small> : null}</button>
          return related ? <div role="presentation" key={item.id ?? index} className="composer__related-choice">
            {option}
            <button type="button" role="option" aria-selected="false" aria-label={`${item.label ?? item.text} · ${related.label}`}
              disabled={refreshing} onClick={() => navigate(related.open)}>{related.label}</button>
          </div> : option
        })
        const label = group || ({ command: 'Commands', skill: 'Skills', reference: 'Mentions', material: 'References', keyword: 'Prompts' }[range!.kind])
        return <div className="composer__suggestion-group" role="group" aria-label={label} key={group}
          data-completion-layout={items.length > 0 && items.every(item => item.layout === 'list') ? 'list' : undefined}>{groups.size > 1 ? <h4>{label}<span>{items.length}</span></h4> : null}{options}</div>
      })}
    </div> : null}
    {choice.feedback ? <div className="composer__suggestion-feedback composer__choice-status" role="status"><span>{choice.feedback}</span>
      <button type="button" aria-keyshortcuts="Escape" onClick={() => { dismiss(); focusEditor() }}>
        {choice.pending ? 'Cancel' : 'Dismiss'} <kbd aria-hidden="true">Esc</kbd>
      </button>
    </div> : null}
    {!choice.blocked && completionFeedback ? <div className="composer__suggestion-feedback" role="status">{completionFeedback}</div> : null}
    </div></DismissableLayer>, overlayContainer) : null}
  </div>
}

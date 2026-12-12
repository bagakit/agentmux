import { TextInput } from '@agentmux/client-ui/input'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type Ref } from 'react'
import type { BrowserInputHistorySnapshot, BrowserInputHistoryTarget } from '../../../shared/contracts'
import { api } from '../lib/api'
import { composerCompositionHandlers, composerRenderValue, type ComposerCompositionState } from '@agentmux/client-ui/composer-composition'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { WindowOverlayPortal } from './WindowOverlayHost'
import { browserAddressSuggestions, retainSelectedAddress, type BrowserAddressSuggestion } from '../lib/browser-address-suggestions'
import { observeInputHistory, publishInputHistory } from '../lib/browser-input-history-changes'
import { BrowserAddressList, pageOptionIndex } from './BrowserAddressList'

export type BrowserAddressInputHandle = { submit(text?: string): void; focus(): void }
type Props = Omit<ComponentPropsWithoutRef<typeof TextInput>, 'value' | 'onChange' | 'onSubmit' | 'onCompositionStart' | 'onCompositionUpdate' | 'onCompositionEnd'> & {
  value: string
  /** Only an address bar over a live page has a location distinct from its draft. */
  pageAddress?: string | undefined
  onValueChange(value: string): void
  /** A refusal before dispatch keeps the draft out of submitted input history. */
  onSubmit(value: string): void | false
  onHistoryNotice(notice: string | null): void
  onDeferredHistoryFailure(notice: string): void
  onHistoryChange?(): void
  historyTarget: BrowserInputHistoryTarget | null
  submitDisabled?: boolean
  ref?: Ref<BrowserAddressInputHandle>
}

/** One human-input consumer; navigation, Profile and durable history remain Main-owned. */
export function BrowserAddressInput({ value, pageAddress, onValueChange, onSubmit, onHistoryNotice, onDeferredHistoryFailure, onHistoryChange, historyTarget, submitDisabled = false, ref, onFocus, onBlur, onKeyDown, onContextMenu, onClick, onMouseDown, onSelect, ...props }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const request = useRef(0)
  const currentTarget = historyTarget?.kind === 'browser' ? `browser:${historyTarget.browserId}:${historyTarget.profileId}` : historyTarget ? `workspace:${historyTarget.workspaceId}` : ''
  const targetKey = useRef(currentTarget)
  targetKey.current = currentTarget
  const [composition, setComposition] = useState<ComposerCompositionState>(null)
  const composing = useRef(false)
  const [editing, setEditing] = useState(false)
  const firstClick = useRef(false)
  const draftSelection = useRef<{ key: string; value: string; start: number; end: number; direction: HTMLInputElement['selectionDirection'] } | null>(null)
  const withdrawnSelection = useRef<{ key: string; value: string; start: number; end: number } | null>(null)
  const ime = composerCompositionHandlers({ state: composition, setState: setComposition, writeValue: onValueChange })
  const [loadedHistory, setLoadedHistory] = useState<{ key: string; snapshot: BrowserInputHistorySnapshot } | null>(null)
  const history = loadedHistory?.key === currentTarget ? loadedHistory.snapshot : null
  const [open, setOpen] = useState(false)
  const [filtering, setFiltering] = useState(false)
  const [loading, setLoading] = useState(false)
  const [choice, setChoice] = useState<Pick<BrowserAddressSuggestion, 'source' | 'text'> | null>(null)
  const selectedText = choice?.text ?? null
  const [notice, setNotice] = useState<string | null>(null)
  const [completion, setCompletion] = useState<{ key: string; prefix: string; text: string } | null>(null)
  const preview = open && completion?.key === currentTarget && completion.prefix === value ? completion : null
  const id = useId()
  // The open panel owns its recovery control. Its host takes over on dismissal.
  const externalNotice = open ? null : notice
  useEffect(() => onHistoryNotice(externalNotice), [externalNotice, onHistoryNotice])
  // A current URL is context, not a query. Filter only once the person edits it.
  const suggest = useMemo(() => browserAddressSuggestions(history), [history])
  const suggestions = suggest(filtering ? value : '')
  const matches = useMemo(() => suggestions.filter(row => row.source === 'history').length, [suggestions])
  const entries = retainSelectedAddress(suggestions, history, selectedText)
  const selected = entries.findIndex(entry => entry.text === selectedText)
  const live = (key: string, token: number) => targetKey.current === key && request.current === token
  function reportWriteFailure(key: string, token: number, message: string) {
    if (live(key, token)) setNotice(message)
    else onDeferredHistoryFailure(message)
  }
  function acceptHistory(snapshot: BrowserInputHistorySnapshot) {
    setLoadedHistory({ key: currentTarget, snapshot })
    setChoice(row => row?.source === 'history' && !snapshot.entries.some(entry => entry.text === row.text) ? null : row)
    setCompletion(item => item && snapshot.entries.some(row => row.text === item.text) ? item : null)
  }
  // Blur cancels popup reads, never a confirmed change to the saved inputs.
  useLayoutEffect(() => observeInputHistory(history?.scope, snapshot => {
    ++request.current
    setLoading(false)
    acceptHistory(snapshot)
  }), [currentTarget, history?.scope])

  function restoreDraftSelection(node: HTMLInputElement): void {
    const saved = draftSelection.current
    if (saved?.key === currentTarget && saved.value === node.value) node.setSelectionRange(saved.start, saved.end, saved.direction ?? undefined)
  }
  useLayoutEffect(() => {
    const node = input.current
    if (editing && node && node === node.ownerDocument.activeElement) restoreDraftSelection(node)
  }, [editing])
  useLayoutEffect(() => {
    const node = input.current
    if (preview && node && node === node.ownerDocument.activeElement) node.setSelectionRange(preview.prefix.length, preview.text.length)
    const selection = withdrawnSelection.current
    withdrawnSelection.current = null
    if (!preview && selection?.key === currentTarget && selection.value === value && node && node === node.ownerDocument.activeElement) node.setSelectionRange(selection.start, selection.end)
  }, [preview, value, currentTarget])

  async function reload(): Promise<void> {
    const key = currentTarget, target = historyTarget, token = ++request.current
    if (!target) { setNotice('Input history is unavailable until its Workspace and Profile are confirmed. Browsing remains available.'); return }
    setLoading(true)
    try {
      if (!history) {
        const saved = await api.browser.listInputHistory(target, 'saved')
        if (!live(key, token)) return
        acceptHistory(saved)
        setNotice(saved.warning ?? null)
        setLoading(false)
        if (!saved.entries.length) return
      }
      const result = await api.browser.listInputHistory(target)
      if (!live(key, token)) return
      acceptHistory(result); setNotice(result.warning ?? null)
    } catch (error) {
      if (live(key, token)) setNotice(`Input history could not be read: ${presentError(error)}. Your input and browsing remain available; retry history here.`)
    } finally { if (live(key, token)) setLoading(false) }
  }

  function submit(text = preview?.text ?? (open && selected >= 0 ? entries[selected]?.text ?? value : value)): void {
    if (props.disabled || submitDisabled || composing.current) return
    if (!text.trim()) { setOpen(false); onSubmit(text); return }
    if (text !== value) onValueChange(text)
    const key = currentTarget, target = historyTarget
    const accepted = onSubmit(text)
    dismiss()
    if (accepted === false) return
    setFiltering(false)
    const token = request.current
    if (target) {
      // Capture this human submission before navigation/creation; never read a later draft.
      void Promise.resolve().then(() => api.browser.recordInputHistory(target, text)).then(result => {
        if (live(key, token)) {
          acceptHistory(result)
          setNotice(result.outcome === 'url-userinfo' ? 'An address containing login information was not saved to input history.' : null)
        }
        if (result.outcome === 'recorded') {
          publishInputHistory(result)
          if (targetKey.current === key) onHistoryChange?.()
        }
      }).catch(error => {
        const message = `Input history could not be saved: ${presentError(error)}. Browsing continues; retry history here.`
        reportWriteFailure(key, token, message)
      })
    } else setNotice('Input history cannot be saved until its Workspace and Profile are confirmed. Browsing continues.')
  }
  useImperativeHandle(ref, () => ({ submit, focus() {
    draftSelection.current = { key: currentTarget, value, start: 0, end: value.length, direction: null }
    input.current?.focus(); input.current?.select()
  } }))

  useEffect(() => {
    ++request.current; setLoadedHistory(null); setOpen(false); setFiltering(false); setChoice(null); setLoading(false); setNotice(null); setCompletion(null)
    return () => { ++request.current }
  }, [currentTarget])

  function dismiss(): void { ++request.current; setOpen(false); setLoading(false); setChoice(null); setCompletion(null) }

  function showSuggestions(): void {
    if (composing.current || open) return
    setOpen(true)
    void reload()
  }

  function choose(index: number) {
    const { text, source } = entries[index]!
    setOpen(true)
    setCompletion(null)
    // Even a repeated page key at the boundary is a new request to reveal this item.
    setChoice({ text, source })
  }

  // A new query or keyboard action owns the scroll. Repositioning and late artwork do not.
  useLayoutEffect(() => {
    if (open && list.current) list.current.scrollTop = 0
  }, [open, value])
  useLayoutEffect(() => {
    list.current?.toggleAttribute('data-keyboard', !!choice)
    if (open && choice) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [open, choice])

  useLayoutEffect(() => {
    const anchor = input.current, floating = panel.current
    if (!open || !anchor || !floating) return
    // Align with the address field, but clear every row of a wrapped toolbar.
    const toolbar = anchor.closest('.browser-toolbar')
    const field = anchor.closest('label') ?? anchor
    const reference = toolbar ? {
      contextElement: toolbar,
      getBoundingClientRect() {
        const bar = toolbar.getBoundingClientRect(), box = field.getBoundingClientRect()
        return new DOMRect(box.x, bar.y, box.width, bar.height)
      },
    } : anchor
    let disposed = false
    const position = async () => {
      const result = await computePosition(reference, floating, { strategy: 'fixed', placement: 'bottom-start', middleware: [offset(4), flip({ padding: 8 }), shift({ padding: 8 }), size({ padding: 8, apply({ availableWidth, availableHeight, rects }) {
        Object.assign(floating.style, { width: `${Math.min(Math.max(rects.reference.width, 320), availableWidth)}px`, maxHeight: `${Math.min(380, availableHeight)}px` })
      } })] })
      if (disposed) return
      Object.assign(floating.style, { left: `${result.x}px`, top: `${result.y}px`, visibility: 'visible' })
    }
    const stop = autoUpdate(reference, floating, () => { void position() })
    const outside = (event: Event) => { if (!anchor.contains(event.target as Node) && !floating.contains(event.target as Node)) dismiss() }
    const document = anchor.ownerDocument
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => { disposed = true; stop(); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('focusin', outside, true) }
  }, [open])

  function edit(text: string) {
    dismiss()
    draftSelection.current = null
    setFiltering(true)
    onValueChange(text)
    input.current?.focus()
    input.current?.setSelectionRange(text.length, text.length)
  }

  async function remove(text?: string): Promise<void> {
    const target = historyTarget, snapshot = history, key = currentTarget, token = ++request.current
    if (!target || !snapshot) return
    if (panel.current?.contains(panel.current.ownerDocument.activeElement)) input.current?.focus()
    setCompletion(null); setChoice(null)
    try {
      const result = text === undefined ? await api.browser.clearInputHistory(target, snapshot.scope) : await api.browser.removeInputHistory(target, snapshot.scope, text)
      if (live(key, token)) setNotice(null)
      publishInputHistory(result)
      if (targetKey.current === key) onHistoryChange?.()
    } catch (error) {
      reportWriteFailure(key, token, `Input history could not be deleted: ${presentError(error)}. Your input is kept. Check history before retrying.`)
    }
  }

  return <>
    <TextInput {...props} ref={input} role="combobox" aria-autocomplete="both" aria-description={open ? "Use arrows or Page Up and Page Down to choose. Tab enters the selected row actions. Alt+Down focuses history controls. F2 edits a recent input. Shift+Delete removes it." : undefined} aria-expanded={open} aria-controls={open ? id : undefined} aria-activedescendant={open && selected >= 0 && entries[selected] ? `${id}-${selected}` : undefined}
      value={composerRenderValue(!editing && !open && pageAddress ? pageAddress : preview?.text ?? value, composition)} autoComplete="off"
      onChange={event => {
        setEditing(true)
        const next = event.currentTarget.value, native = event.nativeEvent as InputEvent
        setCompletion(null); setChoice(null); setFiltering(true); ime.change(next)
        const candidates = native.inputType === 'insertText' && !composing.current && !native.isComposing && next.length > value.length && next.startsWith(value) &&
          event.currentTarget.selectionStart === next.length && event.currentTarget.selectionEnd === next.length
          ? suggest(next) : []
        const index = candidates.findIndex(row => row.source === 'history' && row.text.length > next.length && row.text.toLocaleLowerCase().startsWith(next.toLocaleLowerCase()))
        if (index >= 0) {
          const text = candidates[index]!.text
          setCompletion({ key: currentTarget, prefix: next, text }); setChoice({ text, source: 'history' })
        }
        if (!open) showSuggestions()
      }}
      onCompositionStart={event => { composing.current = true; dismiss(); ime.compositionStart(preview ? value : event.currentTarget.value) }}
      onCompositionUpdate={event => ime.compositionUpdate(event.currentTarget.value)}
      onCompositionEnd={event => { composing.current = false; setFiltering(true); ime.compositionEnd(event.currentTarget.value) }}
      onMouseDown={event => {
        onMouseDown?.(event)
        const node = event.currentTarget
        firstClick.current = !!pageAddress && node !== node.ownerDocument.activeElement && event.detail === 1 &&
          event.button === 0 && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !composing.current
      }}
      onFocus={event => { setEditing(true); onFocus?.(event) }}
      onClick={event => {
        const node = event.currentTarget
        // Wait for release. A drag, a second click or IME input owns its native selection.
        if (firstClick.current && event.detail === 1 && !composing.current && node.selectionStart === node.selectionEnd) {
          if (value === pageAddress) node.select()
          else restoreDraftSelection(node)
        }
        firstClick.current = false
        onClick?.(event); if (!open) showSuggestions()
      }}
      onBlur={event => {
        const node = event.currentTarget
        draftSelection.current = pageAddress && pageAddress !== value ? { key: currentTarget, value,
          start: Math.min(node.selectionStart ?? 0, value.length), end: Math.min(node.selectionEnd ?? 0, value.length), direction: node.selectionDirection } : null
        setEditing(false)
        onBlur?.(event); if (!panel.current?.contains(event.relatedTarget as Node)) dismiss()
      }}
      onSelect={event => {
        onSelect?.(event)
        if (preview && (event.currentTarget.selectionStart !== preview.prefix.length || event.currentTarget.selectionEnd !== preview.text.length)) {
          withdrawnSelection.current = { key: currentTarget, value, start: Math.min(event.currentTarget.selectionStart ?? 0, value.length), end: Math.min(event.currentTarget.selectionEnd ?? 0, value.length) }
          setCompletion(null)
          setChoice(null)
        }
      }}
      onContextMenu={event => { event.stopPropagation(); dismiss(); onContextMenu?.(event) }}
      onKeyDown={event => {
        onKeyDown?.(event)
        if (event.defaultPrevented) return
        if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) { if (event.key === 'Enter') event.preventDefault(); return }
        if (event.key === 'Escape') {
          if (open || pageAddress && value !== pageAddress) {
            event.preventDefault(); event.stopPropagation()
            if (!open) event.currentTarget.blur()
          }
          dismiss(); return
        }
        if (open && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
          const controls = event.altKey && event.key === 'ArrowDown'
          const row = !event.altKey && event.key === 'Tab' && !preview && choice?.source === 'history'
          if (controls || row) {
            if (row) list.current?.toggleAttribute('data-keyboard', true)
            const button = panel.current?.querySelector<HTMLButtonElement>(row
              ? '[aria-selected="true"] button[name="edit"]' : notice ? '[role="status"] button' : 'header button')
            if (button && !button.disabled) { event.preventDefault(); button.focus(); return }
          }
        }
        if (event.key === 'Tab') { dismiss(); return }
        if (open && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          if (event.key === 'F2' && entries[selected]?.source === 'history') {
            event.preventDefault(); edit(entries[selected]!.text); return
          }
          if ((event.key === 'PageDown' || event.key === 'PageUp') && list.current && entries.length) {
            event.preventDefault()
            choose(pageOptionIndex(list.current, selected, event.key === 'PageDown' ? 1 : -1))
            return
          }
        }
        if (event.key === 'Delete' && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && open && entries[selected]?.source === 'history') {
          event.preventDefault(); void remove(entries[selected]!.text); return
        }
        if (preview && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === 'ArrowRight' || event.key === 'End')) {
          event.preventDefault(); onValueChange(preview.text); setCompletion(null); setChoice(null)
          input.current?.setSelectionRange(preview.text.length, preview.text.length); return
        }
        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
          event.preventDefault()
          if (!entries.length) { showSuggestions(); return }
          const step = event.key === 'ArrowDown' ? 1 : -1
          const index = selected < 0 ? step === 1 ? 0 : entries.length - 1 : (selected + step + entries.length) % entries.length
          choose(index); return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          submit()
        }
      }} />
    {open ? <WindowOverlayPortal><div ref={panel} className="browser-address-history" role="dialog" aria-label="Browser input history" style={{ visibility: 'hidden' }}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); input.current?.focus() }
      }}>
      <header><span>Addresses &amp; searches</span>{history && <span className="browser-address-history__count">{matches}</span>}
        <button type="button" disabled={!history?.entries.length} title="Clear all saved inputs in this history"
          onPointerDown={event => event.preventDefault()} onClick={() => void remove()}>Clear all{history?.entries.length ? ` (${history.entries.length})` : ''}</button></header>
      {notice ? <p role="status">{notice}<button type="button" onPointerDown={event => event.preventDefault()} onClick={() => { input.current?.focus(); void reload() }}>Retry history</button></p> : null}
      <BrowserAddressList ref={list} id={id} entries={entries} selected={selected} query={filtering ? value.trim() : ''}
        onOpen={submit} onEdit={edit} onRemove={remove} onCopyError={onDeferredHistoryFailure} />
      {loading && !entries.length ? <p>Reading input history…</p> : null}
      {!loading && !notice && (!history || !history.entries.length || !entries.length) ? <p>{!history ? 'Input history is not loaded.' : history.entries.length ? 'No matching recent input.' : 'No saved input yet.'}</p> : null}
    </div></WindowOverlayPortal> : null}
  </>
}

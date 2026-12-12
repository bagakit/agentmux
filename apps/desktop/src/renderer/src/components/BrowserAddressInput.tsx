import { TextInput } from '@agentmux/client-ui/input'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type Ref } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { BrowserInputHistorySnapshot, BrowserInputHistoryTarget } from '../../../shared/contracts'
import { api } from '../lib/api'
import { composerCompositionHandlers, composerRenderValue, type ComposerCompositionState } from '@agentmux/client-ui/composer-composition'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { WindowOverlayPortal } from './WindowOverlayHost'
import { browserAddressSuggestions, retainSelectedAddress, type BrowserAddressSuggestion } from '../lib/browser-address-suggestions'
import { observeInputHistory, publishInputHistory } from '../lib/browser-input-history-changes'

const ThemeActionRemoveIcon = semanticIconComponent('action.remove')
const SearchIcon = semanticIconComponent('action.search')
const HistoryIcon = semanticIconComponent('object.history')
const BrowserIcon = semanticIconComponent('object.browser')

function revealSelectedAddress(panel: HTMLElement) {
  // aria-activedescendant keeps focus in the input, so Chromium won't scroll the option.
  panel.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
}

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
  useEffect(() => onHistoryNotice(notice), [notice, onHistoryNotice])
  // A current URL is context, not a query. Filter only once the person edits it.
  const suggestions = useMemo(() => browserAddressSuggestions(history, value, filtering), [history, value, filtering])
  const entries = retainSelectedAddress(suggestions, history, selectedText)
  const selected = entries.findIndex(entry => entry.text === selectedText)
  const live = (key: string, token: number) => targetKey.current === key && request.current === token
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
        if (live(key, token)) setNotice(message)
        else onDeferredHistoryFailure(message)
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
    if (composing.current) return
    setOpen(true)
    void reload()
  }

  useLayoutEffect(() => {
    const floating = panel.current
    if (!open || !floating) return
    if (selected < 0) floating.scrollTop = 0
    else revealSelectedAddress(floating)
  }, [open, selected, entries])

  useLayoutEffect(() => {
    const anchor = input.current, floating = panel.current
    if (!open || !anchor || !floating) return
    let disposed = false
    const position = async () => {
      const result = await computePosition(anchor, floating, { strategy: 'fixed', placement: 'bottom-start', middleware: [offset(4), flip({ padding: 8 }), shift({ padding: 8 }), size({ padding: 8, apply({ availableWidth, availableHeight }) {
        Object.assign(floating.style, { width: `${Math.min(Math.max(anchor.getBoundingClientRect().width, 240), availableWidth)}px`, maxHeight: `${Math.min(280, availableHeight)}px` })
      } })] })
      if (disposed) return
      Object.assign(floating.style, { left: `${result.x}px`, top: `${result.y}px`, visibility: 'visible' })
      revealSelectedAddress(floating)
    }
    const stop = autoUpdate(anchor, floating, () => { void position() })
    const outside = (event: Event) => { if (!anchor.contains(event.target as Node) && !floating.contains(event.target as Node)) dismiss() }
    const document = anchor.ownerDocument
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => { disposed = true; stop(); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('focusin', outside, true) }
  }, [open])

  async function remove(text?: string): Promise<void> {
    const target = historyTarget, snapshot = history, key = currentTarget, token = ++request.current
    if (!target || !snapshot) return
    setCompletion(null); setChoice(null)
    try {
      const result = text === undefined ? await api.browser.clearInputHistory(target, snapshot.scope) : await api.browser.removeInputHistory(target, snapshot.scope, text)
      if (live(key, token)) setNotice(null)
      publishInputHistory(result)
      if (targetKey.current === key) onHistoryChange?.()
    } catch (error) {
      if (live(key, token)) setNotice(`Input history could not be deleted: ${presentError(error)}. Your input and saved history are kept; retry here.`)
    }
  }

  return <>
    <TextInput {...props} ref={input} role="combobox" aria-autocomplete="both" aria-description={open ? "Use arrow keys to choose. Shift+Delete removes the selected recent input." : undefined} aria-expanded={open} aria-controls={open ? id : undefined} aria-activedescendant={open && selected >= 0 && entries[selected] ? `${id}-${selected}` : undefined}
      value={composerRenderValue(!editing && pageAddress ? pageAddress : preview?.text ?? value, composition)} autoComplete="off"
      onChange={event => {
        setEditing(true)
        const next = event.currentTarget.value, native = event.nativeEvent as InputEvent
        setCompletion(null); setChoice(null); setFiltering(true); ime.change(next)
        const candidates = native.inputType === 'insertText' && !composing.current && !native.isComposing && next.length > value.length && next.startsWith(value) &&
          event.currentTarget.selectionStart === next.length && event.currentTarget.selectionEnd === next.length
          ? browserAddressSuggestions(history, next, true) : []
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
        if (event.key === 'Tab') { dismiss(); return }
        if (event.key === 'Delete' && event.shiftKey && open && selected >= 0 && entries[selected]?.source === 'history') {
          event.preventDefault(); void remove(entries[selected]!.text); return
        }
        if (preview && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === 'ArrowRight' || event.key === 'End')) {
          event.preventDefault(); onValueChange(preview.text); setCompletion(null); setChoice(null)
          input.current?.setSelectionRange(preview.text.length, preview.text.length); return
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          setCompletion(null)
          if (!entries.length) { showSuggestions(); return }
          const step = event.key === 'ArrowDown' ? 1 : -1
          const index = selected < 0 ? step === 1 ? 0 : entries.length - 1 : (selected + step + entries.length) % entries.length
          setOpen(true); setChoice(entries[index]!); return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          submit()
        }
      }} />
    {open ? <WindowOverlayPortal><div ref={panel} className="browser-address-history" role="dialog" aria-label="Browser input history" style={{ visibility: 'hidden' }}>
      <header><span>Addresses &amp; searches</span><button type="button" disabled={!history?.entries.length} onPointerDown={event => event.preventDefault()} onClick={() => void remove()}>Clear history</button></header>
      {notice ? <p role="status">{notice}<button type="button" onPointerDown={event => event.preventDefault()} onClick={() => { input.current?.focus(); void reload() }}>Retry history</button></p> : null}
      <ul id={id} role="listbox" aria-label="Recent addresses and searches">{entries.map((entry, index) => <li id={`${id}-${index}`} role="option" aria-selected={selected === index} key={entry.text}>
        <button type="button" className="browser-address-history__choose" aria-label={`${entry.source === 'history' ? 'Open recent input' : entry.kind === 'search' ? 'Search' : 'Open'} ${entry.text}`} title={entry.text}
          onPointerDown={event => event.preventDefault()} onClick={() => submit(entry.text)}>
          <span className="browser-address-history__icon" aria-hidden="true">{entry.faviconDataUrl ? <><BrowserIcon size={15} /><img key={entry.faviconDataUrl} src={entry.faviconDataUrl} alt="" onError={event => { event.currentTarget.hidden = true }} /></> : entry.kind === 'search' ? <SearchIcon size={15} /> : entry.kind === 'address' ? <BrowserIcon size={15} /> : <HistoryIcon size={15} />}</span>
          <span className="browser-address-history__text"><span><Matched text={entry.title} query={filtering ? value.trim() : ''} /></span><small><Matched text={entry.detail} query={filtering ? value.trim() : ''} /></small></span>
        </button>
        {entry.source === 'history' ? <button type="button" className="browser-address-history__delete" aria-label={`Remove input ${entry.text}`} onPointerDown={event => event.preventDefault()} onClick={() => void remove(entry.text)}><ThemeActionRemoveIcon size={12} /></button> : <span className="browser-address-history__action-space" />}
      </li>)}</ul>
      {loading && !entries.length ? <p>Reading input history…</p> : null}
      {!loading && !notice && (!history || !history.entries.length || !entries.length) ? <p>{!history ? 'Input history is not loaded.' : history.entries.length ? 'No matching recent input.' : 'No saved input yet.'}</p> : null}
    </div></WindowOverlayPortal> : null}
  </>
}

function Matched({ text, query }: { text: string; query: string }) {
  const index = query ? text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()) : -1
  return index < 0 ? <>{text}</> : <>{text.slice(0, index)}<mark>{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</>
}

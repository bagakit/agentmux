import { cloneElement, useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from 'react'
import { AnchoredChoice, type ChoiceAnchorGap } from '../../components/AnchoredChoice.js'
import { TextInput } from '../../input/TextInput.js'
import { SemanticIcon } from '../../theme/semantic-icon.js'
import { focusChoice } from '../../lib/choice-focus.js'
import { isImeOwnedKeyboardEvent } from '../../lib/ime-keyboard-event.js'

/** A query and explicit actions in a named panel. The caller owns candidates and results. */
export function SearchChoiceDialog({ open: controlled, onOpenChange, onMenuFocus, label, searchLabel, clearLabel, trigger,
  className = "", grid = false, boundary, anchorGap, previewOnHover = false, presented = true, children }: {
  open?: boolean | undefined
  onOpenChange?(open: boolean): void
  onMenuFocus?(): void
  label: string
  searchLabel: string
  clearLabel: string
  trigger: ReactElement<ComponentPropsWithoutRef<'button'>>
  className?: string
  grid?: boolean
  anchorGap?: ChoiceAnchorGap
  boundary?: (trigger: HTMLButtonElement) => Element | null
  /** A retained owner can hide its portal while keeping the current search. */
  presented?: boolean
  previewOnHover?: boolean
  children(query: string, choose: (action: () => void) => void, search: { value: string; refine(value: string): void }): ReactNode
}) {
  const [localOpen, setLocalOpen] = useState(false)
  const [query, setQuery] = useState('')
  const open = controlled ?? localOpen
  const input = useRef<HTMLInputElement>(null)
  const preview = useRef(false)
  const selected = useRef(false)
  const focusPending = useRef(false)
  const leaving = useRef<(() => void) | null>(null)
  function cancelDeparture() { leaving.current?.(); leaving.current = null }
  const resumeWithoutFocus = useRef(false)
  const current = useRef({ open, onOpenChange, presented })
  current.current = { open, onOpenChange, presented }

  function change(next: boolean) {
    cancelDeparture()
    if (!current.current.presented || current.current.open === next) return
    current.current.open = next
    if (!next) { setQuery(''); focusPending.current = false }
    if (next) selected.current = false
    if (controlled === undefined) setLocalOpen(next)
    current.current.onOpenChange?.(next)
  }
  useEffect(() => cancelDeparture, [])
  useLayoutEffect(() => {
    if (!presented) {
      cancelDeparture()
      focusPending.current = false
      resumeWithoutFocus.current = open
    }
    if (!open) { cancelDeparture(); setQuery(''); resumeWithoutFocus.current = false }
  }, [open, presented])
  function closePreview(pointerType: string, button?: HTMLButtonElement) {
    if (!preview.current || pointerType !== 'mouse') return
    cancelDeparture()
    const close = () => { if (preview.current) change(false) }
    let timer = setTimeout(close, 180)
    // The preview can sit beyond a multiline draft. Only movement toward it extends the grace period.
    const panel = button && input.current?.closest('.search-choice')?.getBoundingClientRect()
    const origin = button?.getBoundingClientRect()
    const document = button?.ownerDocument
    let remaining = Infinity
    const approach = ({ clientX, clientY }: PointerEvent) => {
      if (!origin || !panel || clientX < Math.min(origin.left, panel.left) || clientX > Math.max(origin.right, panel.right)) return
      const above = panel.bottom <= origin.top
      const distance = above ? clientY - panel.bottom : panel.top - clientY
      const gap = above ? origin.top - panel.bottom : panel.top - origin.bottom
      if (distance < 0 || distance > gap || distance >= remaining) return
      remaining = distance
      clearTimeout(timer)
      timer = setTimeout(close, 180)
    }
    if (panel) document?.addEventListener('pointermove', approach)
    leaving.current = () => { clearTimeout(timer); document?.removeEventListener('pointermove', approach) }
  }
  function enterSearch() {
    cancelDeparture()
    preview.current = false
    focusPending.current = true
    input.current?.focus({ preventScroll: true })
  }
  const choose = (action: () => void) => {
    if (!current.current.presented || !current.current.open || trigger.props.disabled) return
    selected.current = true
    action()
    change(false)
  }
  return <AnchoredChoice open={presented && open} onOpenChange={change} label={label} boundary={boundary} anchorGap={anchorGap} onPlaced={() => { if (focusPending.current) enterSearch() }} trigger={cloneElement(trigger, {
    onPointerEnter: event => {
      if (previewOnHover && event.pointerType === 'mouse' && !event.buttons && !event.currentTarget.disabled) {
        cancelDeparture()
        if (!current.current.open) { preview.current = true; change(true) }
      }
    },
    onPointerLeave: event => closePreview(event.pointerType, event.currentTarget),
    onClick: event => {
      if (open && preview.current) { event.preventDefault(); enterSearch() }
      else if (!open) preview.current = false
    },
    onKeyDown: event => {
      if (event.currentTarget.disabled || isImeOwnedKeyboardEvent(event)) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || open && preview.current && ['Enter', ' '].includes(event.key)) {
        event.preventDefault()
        if (open) enterSearch()
        else { preview.current = false; change(true) }
      }
    }
  })} surface={{
    className: ('search-choice ' + className).trim(),
    onOpenAutoFocus: event => {
      event.preventDefault()
      if (!preview.current && !resumeWithoutFocus.current) enterSearch()
      resumeWithoutFocus.current = false
    },
    onCloseAutoFocus: event => { if (current.current.open || preview.current || selected.current) event.preventDefault() },
    onEscapeKeyDown: event => { if (isImeOwnedKeyboardEvent(event)) event.preventDefault() },
    onPointerEnter: () => cancelDeparture(),
    onPointerLeave: event => closePreview(event.pointerType),
    onFocusCapture: () => { onMenuFocus?.(); focusPending.current = false; preview.current = false; cancelDeparture() },
    onKeyDown: event => {
      if (isImeOwnedKeyboardEvent(event)) { event.stopPropagation(); return }
      if (event.target === input.current && event.key === 'Enter') { event.preventDefault(); return }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const target = event.target as HTMLElement
      const choices = () => [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-choice]:not(:disabled)')]
      if (event.key === 'Enter' && choices().includes(target as HTMLButtonElement)) {
        event.preventDefault(); (target as HTMLButtonElement).click()
      } else if (focusChoice(event.nativeEvent, choices, input.current, grid)) event.preventDefault()
    }
  }}>
    <div className="search-choice__search">
      <TextInput ref={input} value={query} placeholder={searchLabel + '…'} aria-label={searchLabel}
        onChange={event => setQuery(event.currentTarget.value)} />
      {query ? <button type="button" className="search-choice__clear" aria-label={clearLabel}
        onClick={() => { setQuery(''); enterSearch() }}><SemanticIcon name="action.close" size={12} /></button> : null}
    </div>
    {open && <div className="search-choice__results">{children(query.trim().toLocaleLowerCase(), choose, { value: query, refine(value) { setQuery(value); enterSearch() } })}</div>}
  </AnchoredChoice>
}

/** Choosing invokes the caller's explicit action through a native button. */
export function SearchChoiceOption({ className, ...props }: Omit<ComponentPropsWithoutRef<'button'>, 'type'>) {
  return <button {...props} type="button" data-choice className={className ? 'search-choice__item ' + className : 'search-choice__item'} />
}

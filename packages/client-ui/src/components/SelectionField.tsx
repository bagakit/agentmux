import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { SearchInput } from '../input/SearchInput.js'
import { focusChoice } from '../lib/choice-focus.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { SemanticIcon } from '../theme/semantic-icon.js'
import { AnchoredChoice, type ChoiceAnchorGap } from './AnchoredChoice.js'

export type SelectionOption = { value: string; label: string; disabled?: boolean; icon?: ReactNode; description?: string; group?: { id: string; label: string; title?: string } }
export type SelectionFieldProps = ({ multiple?: false; confirmSoleMatch?: boolean; value: string | null; onValueChange(value: string): void }
  | { multiple: true; value: readonly string[]; onValueChange(value: string[]): void }) & {
  id?: string | undefined; label: string; options: readonly SelectionOption[]
  disabled?: boolean; className?: string; menuClassName?: string
  menuAnchorGap?: ChoiceAnchorGap
  menuBoundary?: HTMLElement | ((trigger: HTMLButtonElement) => HTMLElement | null) | null; menuContainer?: HTMLElement | null
  triggerLabel?: string | undefined; searchable?: boolean
  /** Select and rank existing options for a non-empty search, preserving their values. */
  filterOptions?(query: string): readonly SelectionOption[]
  open?: boolean; onOpenChange?(open: boolean): void; footer?: ReactNode
  labelledBy?: string | undefined; describedBy?: string | undefined
  appearance?: 'identity' | 'compact'; placeholder?: string; searchPlaceholder?: string; emptyMessage?: string
  missingOptionLabel?: string | undefined; missingOptionDescription?: string | undefined
}

/** A controlled listbox. The host owns the value and available choices. */
export function SelectionField(props: SelectionFieldProps) {
  const { id, label, multiple, value, options, disabled = false, className = '', menuClassName = '',
    menuBoundary, menuAnchorGap, menuContainer, triggerLabel, searchable, open: controlled, onOpenChange, footer, labelledBy, describedBy,
    appearance, placeholder, searchPlaceholder = 'Find options…', emptyMessage = 'No matching options.',
    missingOptionLabel = 'Not in current options', missingOptionDescription } = props
  const descriptionId = useId()
  const [localOpen, setLocalOpen] = useState(false), [query, setQuery] = useState(''), [searchSession, setSearchSession] = useState(options.length > 8)
  const open = controlled ?? localOpen
  const canSearch = searchable ?? (open ? searchSession : options.length > 8)
  const hasDialog = canSearch || Boolean(footer)
  const trigger = useRef<HTMLButtonElement>(null)
  const restoreSelectionFocus = useRef(false)
  const changedOption = useRef<HTMLButtonElement | null>(null)
  const search = useRef<HTMLInputElement>(null), choices = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef(false), typing = useRef({ text: '', at: 0 })
  const needle = query.trim().toLocaleLowerCase()
  const selectedValues = multiple ? new Set(value) : null
  const selectedOptions = selectedValues ? options.filter(option => selectedValues.has(option.value)) : undefined
  const selected = selectedOptions ? selectedOptions[0] : options.find(option => option.value === value)
  const extra = multiple ? Math.max(0, value.length - 1) : 0
  const visible = canSearch && needle ? props.filterOptions?.(query) ?? options.filter(option => [option.group?.label, option.label, option.description].join(' ').toLocaleLowerCase().includes(needle)) : options
  const labelForValue = selected?.label ?? (multiple || value === null ? placeholder : undefined) ?? missingOptionLabel
  const description = selected?.description ? selected.label + ' · ' + selected.description
    : selected?.label ?? (value === null && placeholder ? placeholder : missingOptionDescription) ?? labelForValue
  const title = multiple ? selectedOptions?.map(option => option.label).join(', ') || labelForValue
    : selected || value === null ? description : labelForValue + (missingOptionDescription && missingOptionDescription !== labelForValue
    ? ' · ' + missingOptionDescription : '') + ': ' + value
  useEffect(() => {
    if (!open) { setQuery(''); setSearchSession(false); typing.current = { text: '', at: 0 }; pendingFocus.current = false }
  }, [open])

  const available = () => [...(choices.current?.querySelectorAll<HTMLButtonElement>('[role=option]:not(:disabled)') ?? [])]
  useLayoutEffect(() => {
    const option = changedOption.current
    changedOption.current = null
    if (open && option && !option.isConnected && option.ownerDocument.activeElement === option.ownerDocument.body) {
      const next = search.current ?? choices.current?.querySelector<HTMLButtonElement>('[role=option]:not(:disabled)') ?? trigger.current
      next?.focus({ preventScroll: true })
    }
  }, [open, options])
  const focusInitial = () => {
    pendingFocus.current = true
    const options = available()
    const target = search.current ?? options.find(option => option.getAttribute('aria-selected') === 'true') ?? options[0]
    target?.focus({ preventScroll: true })
    if (target?.ownerDocument.activeElement === target) pendingFocus.current = false
  }
  function change(next: boolean) {
    if (next) restoreSelectionFocus.current = false
    if (controlled === undefined) setLocalOpen(next)
    setSearchSession(next && options.length > 8)
    onOpenChange?.(next)
  }
  function pick(option: SelectionOption, button: HTMLButtonElement) {
    if (disabled || option.disabled) return
    if (props.multiple) {
      if (button.ownerDocument.activeElement === button) changedOption.current = button
      const checked = selectedValues?.has(option.value)
      props.onValueChange(checked ? props.value.filter(id => id !== option.value) : [...props.value, option.value])
      return
    }
    restoreSelectionFocus.current = true
    if (option.value !== props.value) props.onValueChange(option.value)
    change(false)
  }
  const row = (option: SelectionOption, missing = false) => {
    const checked = multiple ? selectedValues?.has(option.value) : option.value === value
    return <button key={option.value} type="button" role="option"
      aria-selected={checked} aria-label={option.group ? [option.group.label, option.label, option.description].filter(Boolean).join(' · ') : undefined} aria-disabled={disabled || option.disabled || undefined} disabled={disabled || option.disabled}
      data-value={option.value} data-missing={missing || undefined} data-disabled={disabled || option.disabled ? '' : undefined}
      className="selection-field__option" tabIndex={-1} onClick={event => pick(option, event.currentTarget)}>
      <span className="selection-field__mark">{checked && <SemanticIcon name="status.selected" size={13} />}</span>
      <span className="selection-field__choice" title={missing ? option.value : [option.label, option.description].filter(Boolean).join(' · ')}>
        {option.icon ? <span className="selection-field__icon" inert aria-hidden="true">{option.icon}</span> : null}
        <span>{option.label}{option.description ? <small className="selection-field__description">{option.description}</small> : null}</span>
      </span>
    </button>
  }

  return <AnchoredChoice open={open} onOpenChange={change} label={label} placement="bottom-start" boundary={menuBoundary} anchorGap={menuAnchorGap} container={menuContainer}
    onPlaced={() => { if (pendingFocus.current) focusInitial() }} trigger={<button ref={trigger} id={id} type="button"
      className={'selection-field ' + className} data-appearance={appearance} aria-label={label} aria-haspopup={hasDialog ? 'dialog' : 'listbox'}
      aria-describedby={[describedBy, descriptionId].filter(Boolean).join(' ')} aria-labelledby={labelledBy}
      data-value={multiple ? undefined : value ?? undefined} title={title} disabled={disabled}
      onKeyDown={event => {
        if (isImeOwnedKeyboardEvent(event) || disabled) return
        if (['ArrowDown', 'ArrowUp', ' ', 'Enter'].includes(event.key)) {
          event.preventDefault()
          if (open) focusInitial(); else change(true)
        }
      }}>
      <span className="selection-field__choice">
        {selected?.icon ? <span className="selection-field__icon" inert aria-hidden="true">{selected.icon}</span> : null}
        <span>{triggerLabel ?? labelForValue}</span>
      </span>
      {extra > 0 ? <span className="selection-field__count" aria-hidden="true">+{extra}</span> : null}
      <span id={descriptionId} hidden>{title}</span><SemanticIcon name="navigation.down" size={13} />
    </button>} surface={{
      role: hasDialog ? 'dialog' : 'listbox', 'aria-label': label, 'aria-orientation': hasDialog ? undefined : 'vertical',
      'aria-multiselectable': !hasDialog && multiple ? true : undefined,
      className: 'selection-field__menu ' + menuClassName,
      'data-appearance': appearance,
      'data-searchable': canSearch || undefined,
      onOpenAutoFocus: event => { event.preventDefault(); focusInitial() },
      onCloseAutoFocus: event => {
        if (!restoreSelectionFocus.current) return
        event.preventDefault()
        const original = trigger.current
        if (!original?.isConnected || original.disabled) return
        const { activeElement, body } = original.ownerDocument
        if (activeElement === body || activeElement === original.closest('[data-overlay-modal-boundary]')) original.focus({ preventScroll: true })
      },
      onEscapeKeyDown: event => { if (isImeOwnedKeyboardEvent(event)) event.preventDefault() },
      onKeyDown: event => {
        if (isImeOwnedKeyboardEvent(event)) { event.stopPropagation(); return }
        if (event.target === search.current && event.key === 'Enter') {
          event.preventDefault()
          if (!props.multiple && props.confirmSoleMatch && needle && visible.length === 1 &&
              !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) available()[0]?.click()
          return
        }
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        const current = event.target as HTMLButtonElement
        if ((event.key === 'Enter' || event.key === ' ') && event.target !== search.current && available().includes(current)) {
          event.preventDefault(); current.click(); return
        }
        if (focusChoice(event.nativeEvent, available, search.current)) { event.preventDefault(); return }
        if (canSearch || event.key.length !== 1 || event.key === ' ') return
        const entries = available()
        const letter = event.key.toLocaleLowerCase(), now = event.timeStamp
        const prefix = now - typing.current.at > 650 || typing.current.text === letter ? letter : typing.current.text + letter
        typing.current = { text: prefix, at: now }
        const start = entries.indexOf(current)
        const next = [...entries.slice(start + 1), ...entries.slice(0, start + 1)].find(option =>
          (option.querySelector('.selection-field__choice > span:last-child')?.firstChild?.textContent ?? '').toLocaleLowerCase().startsWith(prefix))
        if (next) { event.preventDefault(); next.focus() }
      }
    }}>
    {canSearch ? <div className="selection-field__search">
      <SearchInput ref={search} aria-label={'Find ' + label.toLocaleLowerCase()} clearLabel="Clear option search"
        placeholder={searchPlaceholder} value={query} onValueChange={setQuery} />
    </div> : null}
    <div ref={choices} className="selection-field__results" role={hasDialog ? 'listbox' : undefined} aria-label={hasDialog ? label : undefined}
      aria-multiselectable={hasDialog && multiple ? true : undefined}
      tabIndex={hasDialog ? 0 : undefined} onFocus={event => {
        if (event.target === event.currentTarget) available()[0]?.focus({ preventScroll: true })
      }}>
      {open && !multiple && value !== null && !selected && !needle
        ? row({ value, label: labelForValue, ...(missingOptionDescription ? { description: missingOptionDescription } : {}) }, true) : null}
      {open && visible.map((option, index) => <Fragment key={option.value}>
        {option.group && option.group.id !== visible[index - 1]?.group?.id ? <div className="selection-field__group" role="presentation" title={option.group.title}>{option.group.label}</div> : null}
        {row(option)}
      </Fragment>)}
    </div>
    {canSearch && !visible.length ? <p className="selection-field__empty" role="status">{emptyMessage}</p> : null}
    {footer ? <div className="selection-field__footer">{footer}</div> : null}
  </AnchoredChoice>
}

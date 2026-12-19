import { TextInput, type TextInputProps } from '@agentmux/client-ui/input'
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import { defaultRangeExtractor, observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { isImeCompositionKeyDown } from '../lib/ime-composition-keyboard-event'
import { WindowOverlayPortal } from './WindowOverlayHost'

export type MapSearchOption = { id: string; name: string; detail: string }

// Only the input owns the tentative cursor. Moving it must not rerender Focus or reproject the map.
export function CollaborationMapSearchInput({ choices, onLocate, preselect, inputRef, onChange, onKeyDown, ...props }:
  Pick<TextInputProps, 'aria-label' | 'aria-activedescendant' | 'placeholder' | 'title' | 'onChange' | 'onKeyDown'> & {
    value: string
    choices: readonly MapSearchOption[] | undefined
    onLocate(id: string): void
    preselect?: boolean
    inputRef?: RefObject<HTMLInputElement | null>
  }) {
  const local = useRef<HTMLInputElement>(null), input = inputRef ?? local
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState<{ id: string; index: number } | 'removed'>()
  const expanded = Boolean(open && choices && props.value.trim())
  let index = -1
  if (expanded && choices && cursor !== 'removed') {
    if (cursor) index = choices[cursor.index]?.id === cursor.id ? cursor.index : choices.findIndex(item => item.id === cursor.id)
    else if (preselect || choices.length === 1) index = 0
  }
  const selected = choices?.[index]
  const enterChoice = selected ?? (choices?.length === 1 && !cursor ? choices[0] : undefined)
  const dismiss = () => { setOpen(false); setCursor(undefined) }
  useLayoutEffect(() => {
    if (!choices) dismiss()
    else if (expanded && cursor !== 'removed') {
      if (cursor && !selected) setCursor('removed')
      else if (!cursor && selected) setCursor({ id: selected.id, index })
    }
  }, [choices, expanded, cursor, selected, index])
  const highlight = (index: number) => {
    const option = choices?.[index]
    if (option) { setOpen(true); setCursor({ id: option.id, index }) }
  }
  const locate = (id: string) => { dismiss(); onLocate(id) }
  return <>
    <TextInput {...props} ref={input}
      role={choices ? 'combobox' : undefined} aria-autocomplete={choices ? 'list' : undefined}
      aria-expanded={choices ? expanded : undefined} aria-controls={expanded ? listId : undefined}
      aria-activedescendant={choices ? selected ? `${listId}-${index}` : undefined : props['aria-activedescendant']}
      onFocus={() => setOpen(Boolean(choices))} onClick={() => setOpen(Boolean(choices))} onBlur={dismiss}
      onChange={event => { setCursor(undefined); setOpen(true); onChange?.(event) }}
      onKeyDown={event => {
        if (isImeCompositionKeyDown(event)) return
        if (expanded && event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); dismiss()
        } else if (choices?.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault()
          const step = event.key === 'ArrowDown' ? 1 : -1
          highlight(index < 0 ? (step > 0 ? 0 : choices.length - 1) : (index + step + choices.length) % choices.length)
        } else if ((enterChoice || expanded && cursor) && event.key === 'Enter' && !event.metaKey && !event.ctrlKey) {
          event.preventDefault()
          if (enterChoice) locate(enterChoice.id)
        } else onKeyDown?.(event)
      }} />
    {expanded && choices ? <MapSearchResults input={input} id={listId} choices={choices} index={index} query={props.value}
      onHighlight={highlight} onLocate={locate} /> : null}
  </>
}

function MapSearchResults({ input, id, choices, index, query, onHighlight, onLocate }: {
  input: RefObject<HTMLInputElement | null>; id: string; choices: readonly MapSearchOption[]; index: number; query: string
  onHighlight(index: number): void; onLocate(id: string): void
}) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const anchor = input.current?.parentElement, floating = panel.current
    if (!anchor || !floating) return
    return autoUpdate(anchor, floating, () => {
      void computePosition(anchor, floating, { strategy: 'fixed', placement: 'bottom-start',
        middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })] }).then(({ x, y }) => {
        if (panel.current === floating) Object.assign(floating.style, { left: x + 'px', top: y + 'px', visibility: 'visible' })
      })
    })
  }, [input])
  const list = useVirtualizer({
    count: choices.length, getScrollElement: () => panel.current, estimateSize: () => 48, overscan: 3, useFlushSync: false,
    observeElementRect: (instance, emit) => observeElementRect(instance, rect => emit({ ...rect, height: rect.height || 288 })),
    rangeExtractor: range => {
      const rows = defaultRangeExtractor(range)
      if (index >= 0 && !rows.includes(index)) rows.push(index)
      return rows
    }
  })
  useLayoutEffect(() => {
    if (index >= 0) panel.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
    else if (panel.current) panel.current.scrollTop = 0
  }, [index, query])
  return <WindowOverlayPortal><div ref={panel} className="collaboration-map__results" onMouseDown={event => event.preventDefault()}>
    <div id={id} role="listbox" aria-label="Matching Agents" style={{ position: 'relative', height: list.getTotalSize() }}>
      {list.getVirtualItems().map(row => {
        const option = choices[row.index]!
        return <button type="button" role="option" tabIndex={-1} key={option.id} id={`${id}-${row.index}`}
          style={{ position: 'absolute', top: row.start, height: row.size }} title={option.name + '\n' + option.detail}
          aria-posinset={row.index + 1} aria-setsize={choices.length} aria-selected={row.index === index}
          onPointerMove={() => { if (row.index !== index) onHighlight(row.index) }} onClick={() => onLocate(option.id)}>
          <span>{option.name}</span><small>{option.detail}</small>
        </button>
      })}
    </div>
    {!choices.length ? <p role="status">No matching Agent</p> : null}
  </div></WindowOverlayPortal>
}

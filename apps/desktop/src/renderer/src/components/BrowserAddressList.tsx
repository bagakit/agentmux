import { memo, useState, type Ref } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import type { BrowserAddressSuggestion } from '../lib/browser-address-suggestions'

const EditIcon = semanticIconComponent('action.edit')
const CopyIcon = semanticIconComponent('action.copy')
const CopiedIcon = semanticIconComponent('action.confirm')
const RemoveIcon = semanticIconComponent('action.remove')
const SearchIcon = semanticIconComponent('action.search')
const HistoryIcon = semanticIconComponent('object.history')
const BrowserIcon = semanticIconComponent('object.browser')

// Titled pages have a second line. Measure only on a page key, never while scrolling.
export function pageOptionIndex(list: HTMLUListElement, selected: number, step: 1 | -1) {
  const rows = list.children
  const start = selected < 0 ? step === 1 ? 0 : rows.length - 1 : selected
  const top = (index: number) => (rows[index] as HTMLElement).offsetTop
  const limit = top(start) + list.clientHeight * step
  let index = start
  while (rows[index + step] && (limit - top(index)) * step > 0) index += step
  return index
}

type Props = {
  id: string
  ref: Ref<HTMLUListElement>
  entries: BrowserAddressSuggestion[]
  selected: number
  query: string
  onOpen(text: string): void
  onEdit(text: string): void
  onRemove(text: string): void
  onCopyError(message: string): void
}

export function BrowserAddressList({ id, ref, entries, selected, query, onOpen, onEdit, onRemove, onCopyError }: Props) {
  const [copied, setCopied] = useState<string | null>(null)
  return <ul ref={ref} id={id} role="listbox" aria-label="Recent addresses and searches"
    onPointerMove={event => { if (event.movementX || event.movementY) event.currentTarget.removeAttribute('data-keyboard') }}
    onPointerDown={event => { if ((event.target as Element).closest('button')) event.preventDefault() }}
    onClick={async event => {
      const button = (event.target as Element).closest('button')
      if (!button) return
      const text = button.value
      switch (button.name) {
        case 'open': onOpen(text); break
        case 'edit': onEdit(text); break
        case 'remove': onRemove(text); break
        case 'copy':
          setCopied(null)
          if (await copyTextToClipboard(text, error => onCopyError(`Could not copy input: ${presentError(error)}`))) setCopied(text)
      }
    }}>
    {entries.map((entry, index) => <AddressOption key={entry.text} id={`${id}-${index}`} entry={entry}
      selected={selected === index} copied={copied === entry.text} query={query} />)}
  </ul>
}

// Keyboard focus stays in the input. Repaint only the previous and next options when it moves.
const AddressOption = memo(function AddressOption({ id, entry, query, selected, copied }: {
  id: string; entry: BrowserAddressSuggestion; query: string; selected: boolean; copied: boolean
}) {
  const { text, title, detail, faviconDataUrl } = entry
  const recent = entry.source === 'history'
  const Icon = entry.kind === 'search' ? SearchIcon : entry.kind === 'address' ? BrowserIcon : HistoryIcon
  return <li id={id} role="option" aria-selected={selected}>
    <button type="button" name="open" value={text} tabIndex={-1} className="browser-address-history__choose"
      aria-label={`${recent ? 'Open recent input' : entry.kind === 'search' ? 'Search' : 'Open'} ${text}`} title={text}>
      <span className="browser-address-history__icon" aria-hidden="true">
        <Icon size={15} />
        {faviconDataUrl && <img key={faviconDataUrl} src={faviconDataUrl} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true }} />}
      </span>
      <span className="browser-address-history__text">
        <span><Matched text={title} query={query} /></span>
        {detail && detail !== title && <small><Matched text={detail} query={query} /></small>}
      </span>
    </button>
    {recent && <span className="browser-address-history__actions">
      <button type="button" name="edit" value={text} tabIndex={selected ? 0 : -1} aria-label={`Edit input ${text}`} title="Edit in address bar (F2)"><EditIcon size={14} /></button>
      <button type="button" name="copy" value={text} tabIndex={selected ? 0 : -1} aria-label={`Copy input ${text}`} title={copied ? 'Copied' : 'Copy input'}>
        {copied ? <CopiedIcon size={14} /> : <CopyIcon size={14} />}
      </button>
      <button type="button" name="remove" value={text} tabIndex={selected ? 0 : -1} className="browser-address-history__delete"
        aria-label={`Remove input ${text}`} title="Remove from history (Shift+Delete)"><RemoveIcon size={13} /></button>
    </span>}
  </li>
})

function Matched({ text, query }: { text: string; query: string }) {
  const index = query ? text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()) : -1
  return index < 0 ? <>{text}</> : <>{text.slice(0, index)}<mark>{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</>
}

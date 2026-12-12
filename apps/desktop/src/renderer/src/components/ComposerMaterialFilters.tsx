import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { materialTypes, type MaterialFilter } from '../lib/composer-material-filter'
import { SemanticIcon } from './semantic-icons'
import './composer-materials.css'

type Props = {
  group: MaterialFilter
  page: number
  more: boolean
  onGroup(value: MaterialFilter): void
  onPage(value: number): void
}

/** Keep pointer filtering in the original input. Keyboard users can also operate the buttons directly. */
export function ComposerMaterialFilters({ group, page, more, onGroup, onPage }: Props) {
  return <div className="composer-material-filters" onMouseDown={event => event.preventDefault()}>
    <div role="group" aria-label="Reference type" onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || isImeOwnedKeyboardEvent(event)) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
      const index = buttons.indexOf(event.target as HTMLButtonElement)
      const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
      event.preventDefault()
      buttons[next]!.focus()
      onGroup(materialTypes[next]!.group)
    }}>
      {materialTypes.map(({ group: name, label, hint }) => <button type="button" key={name} aria-pressed={name === group}
        title={hint + ' · When focused, ← → switch types and ↓ moves to results'}
        onClick={() => onGroup(name)}>{label}</button>)}
    </div>
    {/* Keep keyboard focus on the paging button when it reaches the end of the list. */}
    {group !== 'All' && (page > 0 || more) ? <div className="composer-material-pages">
      <button type="button" aria-label="Previous references" title="Previous page of matching references" aria-disabled={!page} tabIndex={page ? 0 : -1}
        onClick={page ? () => onPage(page - 1) : undefined}>
        <SemanticIcon name="navigation.back" size={13} />
      </button>
      <span aria-live="polite">Page {page + 1}</span>
      <button type="button" aria-label="Next references" title="Next page of matching references" aria-disabled={!more} tabIndex={more ? 0 : -1}
        onClick={more ? () => onPage(page + 1) : undefined}>
        <SemanticIcon name="navigation.forward" size={13} />
      </button>
    </div> : null}
  </div>
}

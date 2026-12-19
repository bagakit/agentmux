import { useEffect, useRef, useState } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useAppStore } from '../store'
import { hasFocusPrompts } from '../lib/focus-launch-input'
import { useLauncherState } from '../lib/launcher-state'
import { hasComposerDrafts } from '../lib/composer-draft-edits'
import type { FocusProjectOrder } from '../lib/use-focus-project-order'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import * as Menu from './HoverDropdownMenu'
import { InputHistoryPanel } from '../input-history/InputHistoryPanel'
import type { InputHistoryFilter } from '../input-history/input-history-feed'

const PinIcon = semanticIconComponent('action.pin')
const MoreIcon = semanticIconComponent('action.more')
const RefreshIcon = semanticIconComponent('action.refresh')
const DraftIcon = semanticIconComponent('action.edit')
const SelectedIcon = semanticIconComponent('status.selected')
const orders: Record<FocusProjectOrder, string> = { priority: 'Task priority', activity: 'Recent activity', delivery: 'Recent deliveries', interaction: 'Recent interaction', name: 'Project name' }

export function FocusScanActions({ order, onOrderChange, refreshable, pinnedFirst = false, onTogglePinned, onRefreshCards, onOpenLocation, active = true }: {
  active?: boolean
  order: FocusProjectOrder
  refreshable?: boolean
  pinnedFirst?: boolean
  onTogglePinned?: (() => void) | undefined
  onOrderChange(order: FocusProjectOrder): void
  onRefreshCards?: () => void
  onOpenLocation?: ((reference: WorkbenchProjectionSelection) => boolean | void) | undefined
}) {
  const hasProjectDraft = useLauncherState(state => hasFocusPrompts(state.drafts))
  const hasDraft = useAppStore(state => hasComposerDrafts(state.agentComposerDrafts))
  const [menuOpen, setMenuOpen] = useState(false)
  const [inputsOpen, setInputsOpen] = useState(false)
  const [inputFilter, setInputFilter] = useState<InputHistoryFilter>('all')
  const opening = useRef(false)
  const menuRef = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (active) return
    setMenuOpen(false)
    setInputsOpen(false)
    opening.current = false
  }, [active])
  function openInputs(origin: HTMLButtonElement | null, filter: InputHistoryFilter = 'all') {
    setInputFilter(filter)
    returnTo.current = origin
    opening.current = true
    setInputsOpen(true)
  }

  return <div className="focus-scan-actions">
    {hasDraft || hasProjectDraft ? <IconButton type="button" aria-label="Drafts" title="Review saved drafts" className="focus-scan-actions__draft"
      onClick={event => openInputs(event.currentTarget, 'draft')}><DraftIcon size={14} /></IconButton> : null}
    {onTogglePinned ? <IconButton type="button" className="focus-scan-actions__pins" aria-label="Pinned first" aria-pressed={pinnedFirst}
      title={pinnedFirst ? 'Pinned first · Use the selected order for all projects' : 'Show pinned projects first in saved order'}
      onClick={onTogglePinned}><PinIcon size={14} /></IconButton> : null}
    <Menu.Root open={active && menuOpen} onOpenChange={setMenuOpen}>
      <Menu.Trigger asChild><IconButton ref={menuRef} type="button" aria-label="Focus actions" aria-description={refreshable ? 'Updated project order available' : undefined}
        title={`Focus actions · ${orders[order]}${refreshable ? ' · Updated project order available' : ''}`}>
        {order === 'delivery' ? <span className="focus-scan-actions__order">Deliveries</span> : null}
        {refreshable ? <RefreshIcon size={15} /> : <MoreIcon size={15} />}
      </IconButton></Menu.Trigger>
      <Menu.Portal><Menu.Content className="tab-context-menu focus-scan-actions__menu" align="end" sideOffset={4} collisionPadding={8}
        onCloseAutoFocus={event => { if (opening.current) event.preventDefault() }}>
        <Menu.Label className="tab-context-menu__hint">{pinnedFirst ? 'Sort unpinned projects' : 'Sort all projects'}</Menu.Label>
        <Menu.RadioGroup value={order}>
          {(Object.entries(orders) as [FocusProjectOrder, string][]).map(([value, label]) => <Menu.RadioItem key={value} value={value} onSelect={() => onOrderChange(value)} className="tab-context-menu__item">
            <span className="focus-scan-actions__mark"><Menu.ItemIndicator><SelectedIcon size={13} /></Menu.ItemIndicator></span>{label}
          </Menu.RadioItem>)}
        </Menu.RadioGroup>
        {refreshable ? <Menu.Item className="tab-context-menu__item" onSelect={() => onOrderChange(order)}><RefreshIcon size={13} />Update project order</Menu.Item> : null}
        <Menu.Separator className="tab-context-menu__separator" />
        {onRefreshCards ? <Menu.Item className="tab-context-menu__item" onSelect={onRefreshCards}><RefreshIcon size={13} />Refresh card order</Menu.Item> : null}
        <Menu.Item className="tab-context-menu__item" onSelect={() => openInputs(menuRef.current)}><DraftIcon size={13} />Input history</Menu.Item>
      </Menu.Content></Menu.Portal>
    </Menu.Root>
    <InputHistoryPanel open={active && inputsOpen} initialFilter={inputFilter} onOpenChange={setInputsOpen} onOpenLocation={onOpenLocation} onClose={restoreFocus => {
      opening.current = false
      if (!active || !restoreFocus) return
      ;(returnTo.current?.isConnected ? returnTo.current : menuRef.current)?.focus({ preventScroll: true })
    }} />
  </div>
}

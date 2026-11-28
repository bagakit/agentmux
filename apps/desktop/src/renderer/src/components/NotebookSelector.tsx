import * as DropdownMenu from './HoverDropdownMenu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { Notebook } from '@agentmux/core/notebook-catalog'
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const NotebookIcon = semanticIconComponent('object.notebook')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const MoreIcon = semanticIconComponent('action.more')
const CollectSourcesIcon = semanticIconComponent('action.collect-sources')
const RemoveIcon = semanticIconComponent('action.remove')
const ThemeActionCreateNotebookIcon = semanticIconComponent('action.create-notebook')


/** Switch directory presentation; the original Notebook and file owners stay intact. */
export function NotebookSelector({ notebooks, selectedId, onSelect, onCreate, pending, triggerRef, active, onCollect, onOpenDeletion, pendingDeletion }: {
  notebooks: Notebook[]; selectedId: string | null; onSelect(id: string): void; onCreate(): void; pending: boolean; triggerRef?: RefObject<HTMLButtonElement | null>; active: boolean
  onCollect?(book: Notebook): void; onOpenDeletion?: (() => void) | undefined; pendingDeletion?: string | undefined
}) {
  const current = notebooks.find(book => book.notebookId === selectedId)
  const creating = useRef(false), activeRef = useRef(active)
  activeRef.current = active
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!active) setOpen(false) }, [active])
  // Reflow can move one trigger under the other’s stationary pointer after Escape.
  const pointer = useRef<{ x: number; y: number } | null>(null)
  function rememberPointer(event: PointerEvent) {
    pointer.current = { x: event.clientX, y: event.clientY }
  }
  function checkHover(event: PointerEvent) {
    if (pointer.current?.x === event.clientX && pointer.current.y === event.clientY) event.preventDefault()
  }
  return <div className="recall-current-notebook" onPointerMoveCapture={rememberPointer} onPointerDownCapture={rememberPointer}
    onPointerLeave={() => { pointer.current = null }}>
    <DropdownMenu.Root modal={false} open={active && open} onOpenChange={value => setOpen(active && value)}>
      <DropdownMenu.Trigger asChild onPointerEnter={checkHover}><button ref={triggerRef} className="recall-notebook-selector" aria-label="Switch notebook" title={current?.name}>
        <NotebookIcon size={18} strokeWidth={1.5} /><strong>{current?.name ?? (selectedId ? 'Notebook unavailable' : 'Loading notebooks…')}</strong><ThemeNavigationDownIcon size={14} />
      </button></DropdownMenu.Trigger>
      <DocumentOverlayPortal component={DropdownMenu.Portal}>
        <DropdownMenu.Content className="recall-notebook-menu" align="start" sideOffset={5} collisionPadding={8} aria-label="Choose notebook" onCloseAutoFocus={event => { if (!activeRef.current || creating.current) event.preventDefault(); creating.current = false }}>
          <DropdownMenu.Label className="recall-notebook-menu-label">Your notebooks</DropdownMenu.Label>
          <DropdownMenu.RadioGroup className="recall-notebook-menu-books" value={selectedId ?? ''} onValueChange={onSelect}>
            {notebooks.map(book => <DropdownMenu.RadioItem key={book.notebookId} value={book.notebookId} className="recall-notebook-menu-item" aria-label={`Switch to notebook: ${book.name}`}>
              <NotebookIcon size={14} aria-hidden="true" /><span>{book.name}</span><DropdownMenu.ItemIndicator className="recall-notebook-menu-check"><ThemeStatusSelectedIcon size={14} aria-label="Current notebook" /></DropdownMenu.ItemIndicator>
            </DropdownMenu.RadioItem>)}
          </DropdownMenu.RadioGroup>
          <DropdownMenu.Separator className="recall-notebook-menu-separator" />
          <DropdownMenu.Item className="recall-notebook-menu-item" aria-label="New notebook" disabled={pending} onSelect={() => { creating.current = true; onCreate() }}><ThemeActionCreateNotebookIcon size={14} /><span>New notebook</span></DropdownMenu.Item>
        </DropdownMenu.Content>
      </DocumentOverlayPortal>
    </DropdownMenu.Root>
    {active && current && onCollect ? <NotebookActions key={current.notebookId} notebook={current} onPointerEnter={checkHover}
      onCollect={() => onCollect(current)} onOpenDeletion={onOpenDeletion} pendingDeletion={pendingDeletion} /> : null}
  </div>
}

/** Scoped to the selected book. A dialog takes focus only on explicit selection. */
function NotebookActions({ notebook, onCollect, onOpenDeletion, pendingDeletion, onPointerEnter }: {
  onPointerEnter(event: PointerEvent): void
  notebook: Notebook; onCollect(): void; onOpenDeletion?: (() => void) | undefined; pendingDeletion?: string | undefined
}) {
  const trigger = useRef<HTMLButtonElement>(null), openingDialog = useRef(false)
  function openDialog(action: () => void) {
    openingDialog.current = true
    trigger.current?.focus({ preventScroll: true })
    action()
  }
  return <DropdownMenu.Root modal={false}>
    <DropdownMenu.Trigger asChild onPointerEnter={onPointerEnter}>
      <button ref={trigger} type="button" className="survey-icon-button" aria-label="Notebook actions" title={`Actions for ${notebook.name}`}>
        <MoreIcon size={16} aria-hidden="true" />
      </button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="recall-notebook-menu recall-notebook-actions-menu" align="end" sideOffset={5} collisionPadding={8}
        aria-label={`Actions for ${notebook.name}`} onCloseAutoFocus={event => {
          if (openingDialog.current || !trigger.current?.isConnected) event.preventDefault()
          openingDialog.current = false
        }}>
        <DropdownMenu.Label className="recall-notebook-menu-label">{notebook.name}</DropdownMenu.Label>
        <DropdownMenu.Item className="recall-notebook-menu-item" aria-label="Save notebook to Topic" onSelect={() => openDialog(onCollect)}>
          <CollectSourcesIcon size={14} /><span>Save notebook to Topic…</span>
        </DropdownMenu.Item>
        {onOpenDeletion ? <>
          <DropdownMenu.Separator className="recall-notebook-menu-separator" />
          <DropdownMenu.Item className="recall-notebook-menu-item" data-danger={!pendingDeletion}
            aria-label={pendingDeletion ? `Check deletion of ${pendingDeletion}` : 'Delete notebook'} onSelect={() => openDialog(onOpenDeletion)}>
            <RemoveIcon size={14} /><span>{pendingDeletion ? `Check deletion of “${pendingDeletion}”…` : 'Delete notebook…'}</span>
          </DropdownMenu.Item>
        </> : null}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}

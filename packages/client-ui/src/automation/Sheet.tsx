import type { ReactNode } from 'react'
import * as Dialog from '../components/Modal.js'
import { IconButton } from '../components/IconButton.js'
import { SemanticIcon as Icon } from '../theme/semantic-icon.js'
import type { Display } from './display.js'

/** Use the host modal scope for focus, nested Escape, IME and window ownership. */
export function Sheet({
  display,
  title,
  children,
  onClose,
}: {
  display: Display
  title: string
  children: ReactNode
  onClose(): void
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="aw-scrim" />
        <Dialog.Content className="aw-sheet" aria-describedby={undefined}>
          <div className="aw-sheet-heading">
            <Dialog.Title>{title}</Dialog.Title>
            <IconButton aria-label={display.t('Close', '关闭')} onClick={onClose}>
              <Icon name="action.close" />
            </IconButton>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

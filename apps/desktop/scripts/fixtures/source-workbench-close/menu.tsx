import { createRoot } from 'react-dom/client'
import { createElement } from 'react'
import { SelectionField } from '../../../src/renderer/src/components/SelectionField'
import { ConfirmationDialog } from '../../../src/renderer/src/components/ConfirmationDialog'
import { mountThemeRuntime } from '@agentmux/client-ui/theme'
import { computePosition, flip, offset, shift, size } from '@floating-ui/dom'

mountThemeRuntime(window, { appAppearance: new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark' })
const operation = document.querySelector<HTMLElement>('.agent-operation-feedback__popover')
const trigger = document.querySelector<HTMLElement>('.focus-source-close-feedback [data-operation-action="details"]')
if (operation && trigger) {
  const host = operation.closest<HTMLElement>('[popover]')
  if (host && !host.matches(':popover-open')) host.showPopover()
  void computePosition(trigger, operation, { strategy: 'fixed', placement: 'bottom-start',
    middleware: [offset(6), flip(), shift({ padding: 12 }), size({ padding: 12, apply: ({ availableWidth, availableHeight }) => {
      Object.assign(operation.style, { maxHeight: Math.max(0, availableHeight) + 'px', maxWidth: Math.max(0, availableWidth) + 'px' })
    } })] }).then(({ x, y }) => Object.assign(operation.style, { left: x + 'px', top: y + 'px', visibility: 'visible' }))
}

// Replay the shared modal and field using the actual consumer's text and exact
// choice values. Their real overlay context and Floating UI measure Electron.
const menu = document.querySelector('.selection-field__menu')
const dialog = document.querySelector('.confirmation-dialog')
if (menu && dialog) {
  const options = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]:not([data-missing])')].map(option => ({
    value: option.dataset.value!, label: option.querySelector('.selection-field__choice > span:last-child')?.firstChild?.textContent ?? '',
    description: option.querySelector('.selection-field__description')?.textContent ?? ''
  }))
  const title = dialog.querySelector('.confirmation-dialog__title')!.textContent!, subject = dialog.querySelector('.confirmation-dialog__subject')!.textContent!
  const description = dialog.querySelector('.confirmation-dialog__description')!.textContent!
  for (const host of document.querySelectorAll('.window-overlay-host')) host.remove()
  const host = document.createElement('div'); document.body.append(host)
  createRoot(host).render(createElement(ConfirmationDialog, { open: true, title, subject, description, confirmLabel: 'Review close', confirmDisabled: true, intent: 'neutral',
    feedback: createElement(SelectionField, { label: 'Original position', missingOptionLabel: 'Choose a position', value: '', options, open: true, onValueChange() {} }), onCancel() {}, onConfirm() {} }))
}

/** Shared by Topic membership and project ordering for one Focus surface. */
export type FocusScanPointer = {
  over?: string | undefined
  down?: string | undefined
  clicked?: Element | null
}

export const sectionSelector = '[data-focus-order-key]'
const openScanControls = '.is-menu-open, .focus-context--renaming, [aria-haspopup][aria-expanded="true"], .focus-project-lanes__axis[data-state="open"], [data-focus-collection-review]'

export function occupiedScanSection(section: HTMLElement, pointer: FocusScanPointer) {
  const key = section.dataset.focusOrderKey
  if (key && (pointer.over === key || pointer.down === key)) return true
  if (focusedScanControl(section, pointer)?.closest(sectionSelector) === section) return true
  for (const control of section.querySelectorAll(openScanControls)) {
    if (control.closest(sectionSelector) === section) return true
  }
  const selection = section.ownerDocument.getSelection()
  return !!selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(section)
}

export function watchScanRelease(root: HTMLElement, sections: ReadonlySet<HTMLElement>, pointer: FocusScanPointer, release: () => void) {
  const doc = root.ownerDocument
  const check = () => {
    for (const section of sections) {
      if (!root.contains(section) || !occupiedScanSection(section, pointer)) {
        release()
        return
      }
    }
  }
  const observer = new MutationObserver(check)
  for (const section of sections) {
    observer.observe(section, { childList: true, subtree: true, attributeFilter: ['aria-expanded', 'class', 'data-state'] })
  }
  const events = ['focusin', 'focusout', 'pointerout', 'pointerup', 'pointercancel', 'dragend', 'keyup', 'selectionchange']
  for (const name of events) doc.addEventListener(name, check)
  doc.defaultView?.addEventListener('blur', check)
  check()
  return () => {
    observer.disconnect()
    for (const name of events) doc.removeEventListener(name, check)
    doc.defaultView?.removeEventListener('blur', check)
  }
}

/** Only non-editing controls may keep incidental focus after a pointer click. */
export function clickedScanControl(target: EventTarget | null) {
  if (!(target instanceof Element)) return null
  const control = target.closest('label')?.control ?? target
  if (control.closest('textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="button"])')) return null
  return control.closest('button, a[href], input, [tabindex]')
}

/** The last pointer action in a portal can restore its trigger, even if a key opened it. */
export function clickedScanTrigger(root: HTMLElement, target: EventTarget | null) {
  const panel = target instanceof Element && target.closest('[data-focus-group-details]')
  return panel && panel.id ? root.querySelector(`[aria-controls="${CSS.escape(panel.id)}"]`) : null
}

export function focusedScanControl(root: HTMLElement, pointer: FocusScanPointer) {
  const active = root.ownerDocument.activeElement
  return active !== pointer.clicked && root.contains(active) ? active : null
}

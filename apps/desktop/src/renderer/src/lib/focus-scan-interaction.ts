/** Shared by Topic membership and project ordering for one Focus surface. */
export type FocusScanPointer = {
  over?: string | undefined
  down?: string | undefined
  clicked?: Element | null
}

export const openScanControls = '.is-menu-open, .focus-context--renaming, [aria-haspopup][aria-expanded="true"], .focus-project-lanes__axis[data-state="open"]'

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

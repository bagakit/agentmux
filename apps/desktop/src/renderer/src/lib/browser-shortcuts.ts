import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { BROWSER_PAGE_SHORTCUTS, browserPageShortcut, type BrowserPageShortcutAction } from '../../../shared/browser-page-shortcuts'
import { isMacPlatform } from './host-platform'
import { formatChord } from './shortcut-cheat-sheet'
import type { ShortcutEvent } from './shortcut-registry'
import { claimSurfaceChords, surfaceChordOwner } from './surface-chord-owners'

/** The page action a keydown inside a Browser surface asks for; composing keys and every other chord pass through. */
export function browserShortcutAction(event: ShortcutEvent, isMac: boolean): BrowserPageShortcutAction | null {
  if (isImeOwnedKeyboardEvent(event)) return null
  return browserPageShortcut({ key: event.key, meta: Boolean(event.metaKey), control: Boolean(event.ctrlKey),
    shift: Boolean(event.shiftKey), alt: Boolean(event.altKey) }, isMac)
}

function isHistory(action: BrowserPageShortcutAction | null): boolean {
  return action === 'back' || action === 'forward'
}

function ownsBrowserNavigation(event: ShortcutEvent): boolean {
  const action = browserShortcutAction(event, isMacPlatform())
  return isHistory(action) || action === 'reopen'
}

/** Window capture yields only these chords, even when the current page has no history. */
export function claimBrowserToolbar(node: HTMLFormElement | null) {
  if (node) return claimSurfaceChords(node, ownsBrowserNavigation)
}

export function browserSurfaceShortcut(target: Element, event: KeyboardEvent): BrowserPageShortcutAction | null {
  const action = browserShortcutAction(event, isMacPlatform())
  if (!action) return null
  const owner = surfaceChordOwner(target)
  // Portal menus bubble through React but have no claim from the toolbar in the actual document.
  if (isHistory(action)) return owner === ownsBrowserNavigation ? action : null
  return owner && owner !== ownsBrowserNavigation && owner(event) ? null : action
}

export function browserShortcutTitle(action: BrowserPageShortcutAction): string {
  const binding = BROWSER_PAGE_SHORTCUTS.find(item => item.action === action)!
  const isMac = isMacPlatform()
  const keys = formatChord(isMac ? binding.mac : binding.other, isMac)
  return `${binding.label} (${keys.join(isMac ? '' : '+')})`
}

function primaryLetter(key: string) {
  const chord = { key, primary: true, shift: false, alt: false }
  return { keyClass: 'letter' as const, mac: chord, other: chord }
}

function historyKeys(bracket: string, arrow: string) {
  return {
    keyClass: 'named' as const,
    mac: { key: bracket, primary: true, shift: false, alt: false },
    other: { key: arrow, primary: false, shift: false, alt: true }
  }
}

/** One declaration for the native page, the toolbar, and the shortcut inventory. */
export const BROWSER_PAGE_SHORTCUTS = [
  { id: 'browser.focus-address', action: 'focus-address', label: 'Focus address', ...primaryLetter('l') },
  { id: 'browser.back', action: 'back', label: 'Back', ...historyKeys('[', 'arrowleft') },
  { id: 'browser.forward', action: 'forward', label: 'Forward', ...historyKeys(']', 'arrowright') },
  { id: 'browser.reload', action: 'reload', label: 'Reload page', ...primaryLetter('r') },
  { id: 'browser.reopen', action: 'reopen', label: 'Reopen closed page', keyClass: 'letter',
    mac: { key: 't', primary: true, shift: true, alt: false }, other: { key: 't', primary: true, shift: true, alt: false } },
  { id: 'browser.find', action: 'find', label: 'Find in page', ...primaryLetter('f') }
] as const

export type BrowserPageShortcutAction = (typeof BROWSER_PAGE_SHORTCUTS)[number]['action']

/** One key press as Electron's native page input reports it. */
export type BrowserPageKeyInput = { key: string; meta: boolean; control: boolean; shift: boolean; alt: boolean }

/**
 * The page action this exact chord asks for. Every modifier matches exactly and the primary is Cmd on macOS,
 * Ctrl elsewhere. Main's native page entry and the Browser chrome both ask here, so a chord means the same
 * whether the page or its toolbar has focus.
 */
export function browserPageShortcut(input: BrowserPageKeyInput, isMac: boolean): BrowserPageShortcutAction | null {
  const primary = isMac ? input.meta && !input.control : input.control && !input.meta
  const bare = !input.meta && !input.control
  const key = input.key.toLowerCase()
  return BROWSER_PAGE_SHORTCUTS.find(binding => {
    const chord = isMac ? binding.mac : binding.other
    return chord.key === key && chord.shift === input.shift && chord.alt === input.alt && (chord.primary ? primary : bare)
  })?.action ?? null
}

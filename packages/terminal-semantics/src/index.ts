import { Unicode11Addon } from '@xterm/addon-unicode11'

export { applyTerminalCheckpoint, terminalGridMatches } from './checkpoint.js'
export { interleaveTerminalReplay } from './replay.js'

export const TERMINAL_PARSER_OPTIONS = { allowProposedApi: true, convertEol: false } as const
export const UNICODE_WIDTH_VERSION = '11'

type UnicodeHost = { readonly unicode: { activeVersion: string } }

interface WidthAddon {
  activate(host: UnicodeHost): void
  dispose(): void
}

/** Both xterm frontends supply the Unicode provider API before replaying their first byte. */
export function activateTerminalUnicodeWidth(terminal: UnicodeHost & { loadAddon(addon: WidthAddon): void }): string {
  try {
    terminal.loadAddon(new Unicode11Addon())
    terminal.unicode.activeVersion = UNICODE_WIDTH_VERSION
    return terminal.unicode.activeVersion
  } catch (error) {
    console.warn('[terminal] Unicode width table activation failed; keeping the host default', error)
    try { return terminal.unicode.activeVersion } catch { return 'unknown' }
  }
}

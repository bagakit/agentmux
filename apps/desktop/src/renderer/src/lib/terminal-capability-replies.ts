import type { IDisposable, Terminal } from '@xterm/xterm'
import type { AgentMuxTerminalReplyProfile } from '@agentmux/core'
import { TerminalOscFraming } from './terminal-osc-framing'
import { TERMINAL_OSC_CLIPBOARD_MAX_PAYLOAD, terminalOscClipboardWrite } from '../../../shared/terminal-osc-clipboard'
import {
  terminalOscColorQueryReply,
  terminalOscColorQuerySlotsForBody
} from '../../../shared/terminal-osc-color-query'

/** Keep an unclassified Native write from returning uncertain answers to its PTY. */
function guardUnclassifiedTerminalReplies(
  terminal: Pick<Terminal, 'parser'>, framing: TerminalOscFraming, profile: AgentMuxTerminalReplyProfile
): IDisposable {
  const only = (value: number) => (params: (number | number[])[]) => params.length === 1 && params[0] === value
  const handlers = [
    terminal.parser.registerCsiHandler({ final: 'n' }, params => params.length === 1 && (params[0] === 5 || params[0] === 6)),
    terminal.parser.registerCsiHandler({ final: 'c' }, only(0))
  ]
  if (profile !== 'native_dsr_da') handlers.push(
    terminal.parser.registerCsiHandler({ prefix: '>', final: 'c' }, only(0))
  )
  if (profile === 'xterm_sixel_with_default_colors') {
    handlers.push(terminal.parser.registerCsiHandler({ prefix: '?', final: 'n' }, only(6)))
    // OSC and DCS bodies may already be in flight. Consult the permanent
    // handlers so they see the complete payload at its original terminator.
    framing.unclassifiedNativeStrings = true
  }
  return { dispose() {
    framing.unclassifiedNativeStrings = false
    handlers.forEach(handler => handler.dispose())
  } }
}

// Main answers Agent color queries. Both kinds of view consume the query
// in xterm so replay cannot send a second answer to the foreground process.
export function installTerminalOscHandlers(
  terminal: Pick<Terminal, 'options' | 'parser' | 'write'>,
  options: {
    isReplaying: () => boolean
    respondFromRenderer: boolean
    sendInput: (data: string) => void
    isNativeClipboardOnly?: () => boolean
    writeClipboard?: (text: string) => void
  }
) {
  const framing = new TerminalOscFraming()
  const disposables = ([10, 11] as const).map((slot) => terminal.parser.registerOscHandler(
    slot,
    (data) => {
      if (framing.unclassifiedNativeStrings && data.split(';', slot === 10 ? 2 : 1).includes('?')) return true
      const slots = terminalOscColorQuerySlotsForBody(slot, data.trim())
      if (!slots) return false
      if (!options.respondFromRenderer) return true
      framing.effect(() => {
        for (const responseSlot of slots) {
          const reply = terminalOscColorQueryReply(terminal.options.theme ?? {}, responseSlot)
          if (reply) options.sendInput(reply)
        }
      })
      return true
    }
  ))
  // Suppress only xterm's query callbacks across a replay boundary. Its
  // display parser, real keyboard, mouse and focus events remain connected.
  for (const id of [
    { final: 'c' }, { prefix: '>', final: 'c' },
    { final: 'n' }, { prefix: '?', final: 'n' },
    { intermediates: '$', final: 'p' }, { prefix: '?', intermediates: '$', final: 'p' },
    { prefix: '>', final: 'q' }, { prefix: '?', final: 'u' }
  ]) disposables.push(terminal.parser.registerCsiHandler(id, () => framing.historicalCsi))
  disposables.push(terminal.parser.registerCsiHandler(
    { final: 't' }, ([option]) => framing.historicalCsi && (option === 14 || option === 16 || option === 18)
  ))
  // DECRQSS: let xterm compute every supported status and unknown-status
  // response, but only for a complete, uninterrupted live DCS.
  disposables.push(terminal.parser.registerDcsHandler(
    { intermediates: '$', final: 'q' }, data => !framing.allowStatusReply(data)
  ))
  const writeClipboard = options.writeClipboard
  if (writeClipboard) {
    disposables.push(terminal.parser.registerOscHandler(52, (data) => {
      // A pending terminator must not retain an oversized clipboard body.
      if (data.length > TERMINAL_OSC_CLIPBOARD_MAX_PAYLOAD) return true
      framing.effect(() => {
        // Check at dispatch, including an ST completed in a later batch.
        if (options.isNativeClipboardOnly?.()) return
        const write = terminalOscClipboardWrite(data)
        if (write) writeClipboard(write.text)
      })
      return true
    }))
  }
  return {
    guardUnclassifiedTerminalReplies(profile: AgentMuxTerminalReplyProfile) {
      return guardUnclassifiedTerminalReplies(terminal, framing, profile)
    },
    write(data: string | Uint8Array, live: boolean): Promise<void> {
      return framing.write(terminal, data, live && !options.isReplaying())
    },
    breakContinuity() { framing.breakContinuity() },
    dispose() {
      framing.dispose()
      for (const disposable of disposables) disposable.dispose()
    }
  }
}

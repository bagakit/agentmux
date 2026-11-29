import type { Terminal } from '@xterm/xterm'

const ESC = 0x1b
const CAN = 0x18
const BEL = 0x07
const C1 = 0xc2 // U+0080..U+009F arrive as two UTF-8 bytes.
const BACKSLASH = 0x5c
const OSC = 0x5d
const DCS = 0x50

type Ending = 'osc' | 'dcs' | 'pending' | 'discard'
type ScopeChange = { offset: number; ending: Ending }

/** xterm calls OSC and DCS handlers at ESC, including a lone ESC or the start of CSI.
 * Check only the raw boundaries. xterm still selects and decodes the payload.
 * Matching callbacks to a queue of frames is unsafe: malformed or oversized
 * commands can be skipped entirely by xterm.
 */
export class TerminalOscFraming {
  private previous = -1
  private escaped = false
  private frame: 'osc' | 'dcs' | 'malformed' | undefined
  private afterCut = false
  private ending: Ending = 'discard'
  private pending: (() => void) | undefined
  private heldDcsEscape = false
  private retired = false

  breakContinuity(): void {
    // Preserve any held ESC as parser input, but revoke its reply below.
    this.previous = -1
    this.escaped = false
    this.frame = undefined
    this.pending = undefined
    this.ending = 'discard'
    this.afterCut = true
  }

  dispose(): void {
    this.retired = true
    this.breakContinuity()
  }

  get completeDcs(): boolean { return this.ending === 'dcs' }

  effect(apply: () => void): void {
    if (this.ending === 'osc') apply()
    else if (this.ending === 'pending') this.pending = apply
  }

  /** TerminalView serializes writes until xterm confirms parsing. */
  write(terminal: Pick<Terminal, 'write'>, data: string | Uint8Array, live: boolean): Promise<void> {
    // The built-in DCS responder runs inside the parser. Hold only a lone
    // terminator ESC, never the write promise or the request body. Even a
    // rejected ESC must reach xterm: it can start the next control sequence.
    if (this.heldDcsEscape && data.length) {
      this.heldDcsEscape = false
      this.ending = live && !this.afterCut && typeof data !== 'string' && data[0] === BACKSLASH ? 'dcs' : 'discard'
      return new Promise<void>(resolve => terminal.write(Uint8Array.of(ESC), resolve))
        .then(() => this.write(terminal, data, live))
    }
    if (!live || typeof data === 'string') {
      this.breakContinuity()
      return new Promise(resolve => terminal.write(data, resolve))
    }
    if (this.pending && data.length) {
      const apply = this.pending
      this.pending = undefined
      if (data[0] === BACKSLASH) apply()
    }

    const changes = this.scan(data)
    if (this.heldDcsEscape) {
      if (data.length <= 1) return Promise.resolve()
      data = data.subarray(0, -1)
    }
    if (!changes && this.ending === 'discard') {
      return new Promise(resolve => {
        try { terminal.write(data, resolve) }
        catch (error) { this.breakContinuity(); throw error }
      })
    }

    // xterm consumes the unchanged bytes in order. Only switches between
    // valid and invalid endings (or a final lone ESC) split a parser write.
    return new Promise((resolve, reject) => {
      let index = 0
      let offset = 0
      let ending = this.ending
      const next = () => {
        if (offset === data.length || this.retired) {
          this.ending = 'discard'
          resolve()
          return
        }
        this.ending = ending
        const change = changes?.[index++]
        const part = changes ? data.subarray(offset, change?.offset) : data
        offset = change?.offset ?? data.length
        ending = change?.ending ?? 'discard'
        try {
          terminal.write(part, next)
        } catch (error) {
          this.breakContinuity()
          reject(error)
        }
      }
      next()
    })
  }

  private scan(data: Uint8Array): ScopeChange[] | undefined {
    this.ending = 'discard'
    if (!data.length) return
    let previous = this.previous
    this.previous = data[data.length - 1]!
    // Skip ordinary text and CSI redraws. A C1 opener can straddle writes.
    if (!this.frame && previous !== C1 && data.indexOf(C1) < 0) {
      // Ordinary text can contain ']' and 'P' without starting a command.
      if (this.previous >= 0x80 || data.indexOf(OSC) >= 0 || data.indexOf(DCS) >= 0) {
        if (!this.escaped && data.indexOf(ESC) < 0) return
      } else {
        // Printable text before CR/LF clears a carried ESC.
        let end = data.length - 1
        let tail = this.previous
        if (tail === 0x0a && end > 0) tail = data[--end]!
        if (tail === 0x0d && end > 0) tail = data[--end]!
        if (tail >= 0x20 && tail < 0x7f) {
          this.escaped = false
          return
        }
      }
    }

    // Until a new live opener, the parser may still finish a historical
    // command (including at the leading ESC of the new command itself).
    let ending: Ending | undefined = this.afterCut ? 'discard' : undefined
    let changes: ScopeChange[] | undefined
    for (let i = 0; i < data.length; i++) {
      const byte = data[i]!
      const c1 = previous === C1 && byte >= 0x80 && byte <= 0x9f
      if (this.frame && (byte === ESC || (byte === BEL && this.frame !== 'dcs') || (c1 && byte === 0x9c))) {
        if (this.frame === 'dcs' && byte === ESC && i + 1 === data.length) this.heldDcsEscape = true
        const next: Ending = this.frame === 'malformed' ? 'discard'
          : byte !== ESC || data[i + 1] === BACKSLASH ? this.frame
          : i + 1 === data.length ? 'pending' : 'discard'
        if (!ending) this.ending = next
        else if (next !== ending) (changes ??= []).push({ offset: i, ending: next })
        ending = next
        this.frame = undefined
      }
      if (byte === CAN || byte === 0x1a || c1) this.frame = undefined
      if ((previous === ESC && (byte === OSC || byte === DCS)) || (c1 && (byte === 0x9d || byte === 0x90))) {
        this.afterCut = false
        this.frame = byte === DCS || byte === 0x90 ? 'dcs' : 'osc'
      } else if (this.escaped && (byte === OSC || byte === DCS) && !this.afterCut) {
        // xterm ignores some controls and strips invalid UTF-8 between ESC
        // and the opener. A later valid command cannot authorize such an opener.
        this.frame = 'malformed'
      }
      if (byte === ESC) this.escaped = true
      else if (byte === CAN || byte === 0x1a || c1 || (byte >= 0x20 && byte < 0x7f)) this.escaped = false
      previous = byte
    }
    return changes
  }
}

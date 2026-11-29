import type { Terminal } from '@xterm/xterm'

const ESC = 0x1b
const CAN = 0x18
const BEL = 0x07
const C1 = 0xc2 // U+0080..U+009F arrive as two UTF-8 bytes.
const BACKSLASH = 0x5c

type Ending = 'complete' | 'pending' | 'discard'
type ScopeChange = { offset: number; ending: Ending }

/** xterm calls OSC handlers at ESC, including a lone ESC or the start of CSI.
 * Check only the raw boundaries. xterm still selects and decodes the payload.
 * Matching callbacks to a queue of frames is unsafe: malformed or oversized
 * commands can be skipped entirely by xterm.
 */
export class TerminalOscFraming {
  private previous = -1
  private escaped = false
  private frame: 'live' | 'malformed' | undefined
  private afterCut = false
  private ending: Ending = 'discard'
  private pending: (() => void) | undefined
  private retired = false

  breakContinuity(): void {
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

  effect(apply: () => void): void {
    if (this.ending === 'complete') apply()
    else if (this.ending === 'pending') this.pending = apply
  }

  /** TerminalView serializes writes until xterm confirms parsing. */
  write(terminal: Pick<Terminal, 'write'>, data: string | Uint8Array, live: boolean): Promise<void> {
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
    // A printable tail clears ESC state on CSI redraws without ']'. Bracketed
    // logs also need no framing when ESC is absent on both sides of the cut.
    if (!this.frame && data.indexOf(0x9d) < 0 &&
        ((this.previous >= 0x20 && this.previous < 0x7f && data.indexOf(0x5d) < 0) ||
         (!this.escaped && data.indexOf(ESC) < 0))) {
      this.escaped = false
      return
    }

    // Until a new live opener, the parser may still finish a historical
    // command (including at the leading ESC of the new command itself).
    let ending: Ending | undefined = this.afterCut ? 'discard' : undefined
    let changes: ScopeChange[] | undefined
    for (let i = 0; i < data.length; i++) {
      const byte = data[i]!
      const c1 = previous === C1 && byte >= 0x80 && byte <= 0x9f
      if (this.frame && (byte === ESC || byte === BEL || (c1 && byte === 0x9c))) {
        const next: Ending = this.frame === 'malformed' ? 'discard'
          : byte !== ESC || data[i + 1] === BACKSLASH ? 'complete'
          : i + 1 === data.length ? 'pending' : 'discard'
        if (!ending) this.ending = next
        else if (next !== ending) (changes ??= []).push({ offset: i, ending: next })
        ending = next
        this.frame = undefined
      }
      if (byte === CAN || byte === 0x1a || c1) this.frame = undefined
      if ((previous === ESC && byte === 0x5d) || (c1 && byte === 0x9d)) {
        this.afterCut = false
        this.frame = 'live'
      } else if (this.escaped && byte === 0x5d && !this.afterCut) {
        // xterm ignores some controls and strips invalid UTF-8 between ESC
        // and ]. A later valid command cannot authorize such an opener.
        this.frame = 'malformed'
      }
      if (byte === ESC) this.escaped = true
      else if (byte === CAN || byte === 0x1a || c1 || (byte >= 0x20 && byte < 0x7f)) this.escaped = false
      previous = byte
    }
    return changes
  }
}

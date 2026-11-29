import type { SessionReplayResult } from '../../src/shared/contracts'

/** A UTF-8 character may span several original Run byte ranges. */
export function terminalReplayText({ replay }: SessionReplayResult): string {
  const decoder = new TextDecoder()
  return replay.map(chunk => decoder.decode(chunk.dataBytes, { stream: true })).join('') + decoder.decode()
}

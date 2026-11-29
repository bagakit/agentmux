import type { AgentMuxRunAttachment } from '@agentmux/core'
import type { AgentMuxTerminalContinuationStep } from '@agentmux/core/terminal-continuation'
import { joinTerminalByteSpans, selectTerminalOutputSpans } from './live-output.js'

export type TerminalReplayResult = {
  replay: readonly (TerminalReplayChunk & { startByte: number })[]
  gap: AgentMuxRunAttachment['gap']
}

export type TerminalReplayChunk = {
  dataBytes: Uint8Array
  endByte: number
}

/**
 * Keep one xterm write small enough that a large retained scrollback cannot monopolize the
 * renderer. A write still contains a contiguous sequence of terminal bytes; the boundary is
 * only a scheduling boundary, and xterm's parser is explicitly able to continue an escape
 * sequence in the next write.
 */
export const TERMINAL_REPLAY_BATCH_BYTES = 128 * 1024
export const TERMINAL_REPLAY_RESIZES_PER_TASK = 16

type ReplayData = Extract<AgentMuxTerminalContinuationStep, { type: 'data' }>
type TerminalReplayStep = Exclude<AgentMuxTerminalContinuationStep, ReplayData> | { type: 'data'; chunks: ReplayData[] }

/** Group existing byte views. Geometry, read positions and raw byte gaps end a batch. */
export function* batchTerminalReplay(steps: Iterable<AgentMuxTerminalContinuationStep>): Generator<TerminalReplayStep> {
  let chunks: ReplayData[] = []
  let bytes = 0
  for (const step of steps) {
    if (chunks.length && (step.type !== 'data' || step.startByte !== chunks.at(-1)!.endByte ||
      bytes + step.dataBytes.byteLength > TERMINAL_REPLAY_BATCH_BYTES)) {
      yield { type: 'data', chunks }
      chunks = []
      bytes = 0
    }
    if (step.type === 'data') {
      chunks.push(step)
      bytes += step.dataBytes.byteLength
    } else {
      yield step
    }
  }
  if (chunks.length) yield { type: 'data', chunks }
}

// Private to this module/document, just like the parser's task channel. A completed
// continuation leaves the queue; idle terminals retain no callback or posted work.
let workChannel: MessageChannel | undefined
let workPosted = false
const visibleWork = new Set<() => void>()
const hiddenLive = new Set<() => void>()
const hiddenReplay = new Set<() => void>()
let hiddenTurn = false
let replayTurn = false

/** Visibility changes and disposal release only this reader's scheduling wait. */
export function yieldTerminalWork(
  until?: AbortSignal,
  priority: 'visible' | 'hidden-live' | 'hidden-replay' = until ? 'hidden-replay' : 'visible'
): Promise<void> {
  if (until?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    if (!workChannel) {
      const channel = new MessageChannel()
      workChannel = channel
      channel.port1.onmessage = () => {
        // Alternate foreground and background. Within background, alternate live
        // and replay so a burst of checkpoint restores cannot bury protocol replies.
        const runHidden = (hiddenLive.size || hiddenReplay.size) && (hiddenTurn || !visibleWork.size)
        hiddenTurn = !runHidden
        let next = visibleWork
        if (runHidden) {
          const runReplay = hiddenReplay.size > 0 && (replayTurn || !hiddenLive.size)
          replayTurn = !runReplay
          next = runReplay ? hiddenReplay : hiddenLive
        }
        next.values().next().value?.()
        if (visibleWork.size || hiddenLive.size || hiddenReplay.size) channel.port2.postMessage(null)
        else workPosted = false
      }
    }
    const queue = priority === 'visible' ? visibleWork : priority === 'hidden-live' ? hiddenLive : hiddenReplay
    const resume = () => {
      queue.delete(resume)
      until?.removeEventListener('abort', resume)
      resolve()
    }
    queue.add(resume)
    until?.addEventListener('abort', resume)
    // A message task avoids background timer throttling; reusing its ports avoids
    // repeated native port allocation/closure for every small live-output write.
    if (!workPosted) {
      workPosted = true
      workChannel.port2.postMessage(null)
    }
  })
}

/** A retired reader must neither schedule the next batch nor acknowledge an unwritten cursor.
 * Revealing a hidden reader only releases yieldWork; its observation stays alive. */
async function writeTerminalBytes(
  chunks: Iterable<Uint8Array>,
  write: (data: Uint8Array) => Promise<void>,
  yieldWork: () => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  let parts: Uint8Array[] = []
  let length = 0
  const flush = async (): Promise<void> => {
    const current = joinTerminalByteSpans(parts, length)
    parts = []
    length = 0
    await write(current)
    signal?.throwIfAborted()
    await yieldWork()
  }
  for (const dataBytes of chunks) {
    // Split oversized daemon chunks as well as aggregating many small chunks. Terminal control
    // sequences remain ordered across writes, while the host gets a scheduling point at the
    // configured upper bound instead of waiting for the entire scrollback to parse.
    let offset = 0
    while (offset < dataBytes.byteLength) {
      const remaining = TERMINAL_REPLAY_BATCH_BYTES - length
      const take = Math.min(remaining, dataBytes.byteLength - offset)
      parts.push(offset === 0 && take === dataBytes.byteLength ? dataBytes : dataBytes.subarray(offset, offset + take))
      length += take
      offset += take
      if (length === TERMINAL_REPLAY_BATCH_BYTES) {
        await flush()
        signal?.throwIfAborted()
      }
    }
  }
  if (length > 0) {
    await flush()
    signal?.throwIfAborted()
  }
}

/** A synthetic seed has no raw byte range and must not pass through output inspectors. */
export async function restoreTerminalCheckpoint(
  restoreBytes: Uint8Array,
  write: (data: Uint8Array) => Promise<void>,
  yieldWork: () => Promise<void> = yieldTerminalWork,
  signal?: AbortSignal
): Promise<void> {
  await writeTerminalBytes([restoreBytes], write, yieldWork, signal)
}

function* replayBytes(chunks: readonly TerminalReplayChunk[]): Generator<Uint8Array> {
  for (const chunk of chunks) yield chunk.dataBytes
}

/** Restores original output, returning its raw byte cursor rather than the parser write size. */
export async function hydrateTerminalReplay(
  chunks: readonly TerminalReplayChunk[],
  write: (data: Uint8Array) => Promise<void>,
  yieldWork: () => Promise<void> = yieldTerminalWork,
  signal?: AbortSignal
): Promise<number | null> {
  if (chunks.length === 0) return null
  await writeTerminalBytes(replayBytes(chunks), write, yieldWork, signal)
  return chunks.at(-1)!.endByte
}

/** Backfill from the last parsed cursor, leaving queued overlap to the existing byte composer. */
export async function recoverTerminalRetainedOutput(options: {
  cursor: number
  /** Parse through this original byte boundary even when the owner returns a longer suffix. */
  throughByte: number
  signal?: AbortSignal
  yieldWork?: () => Promise<void>
  read(afterByte: number): Promise<TerminalReplayResult>
  write(data: Uint8Array): Promise<void>
}): Promise<{ cursor: number; gap: boolean; incomplete: boolean }> {
  const result = await options.read(options.cursor)
  // Validate continuity before the first write, then join only within a parser batch.
  const { parts, cursor, gap } = selectTerminalOutputSpans(result.replay, options.cursor, options.throughByte)
  if (gap && !result.gap) throw new Error('Retained history did not provide a continuous byte range.')
  await writeTerminalBytes(parts, options.write, options.yieldWork ?? yieldTerminalWork, options.signal)
  return { cursor, gap: result.gap !== null, incomplete: result.gap === null && cursor < options.throughByte }
}

/** Public parser facts; neither an alternate repaint nor a row cache is an output archive. */
export function terminalHistoryBoundary(buffer: { type: 'normal' | 'alternate'; length: number }, rows: number, scrollback: number): string | null {
  if (buffer.type === 'alternate') return 'The full-screen buffer has no terminal scrollback. Earlier output depends on the application’s history controls.'
  if (buffer.length >= rows + scrollback) return `This terminal view retains up to ${scrollback} normal-buffer history lines. Earlier Runtime bytes may still be retained.`
  return null
}


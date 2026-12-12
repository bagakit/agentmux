import { composeTerminalLiveOutputWrite } from '@agentmux/client-ui/terminal/live-output'
import { TERMINAL_REPLAY_BATCH_BYTES } from '@agentmux/client-ui/terminal/replay'
import type { AgentMuxRunState, AgentMuxTerminalContinuation } from '@agentmux/core'
import type { SessionReplayResult } from '../../../shared/contracts'
import { TERMINAL_REVEAL_DEADLINE_MS } from './terminal-reveal'
import { agentViabilityFromProcessState, type StepOutcome } from './service-window-notice'

export type TerminalContinuationAbsence = Extract<AgentMuxTerminalContinuation, { type: 'unknown' | 'unavailable' }> & { duringReconnect?: boolean }

export function terminalContinuationOutcome(absence: TerminalContinuationAbsence | null, processState: AgentMuxRunState, liveInputAvailable: boolean): StepOutcome {
  if (!absence) return { completed: true }
  const reasons: Record<TerminalContinuationAbsence['reason'], string> = {
    origin_unknown: 'The Runtime did not observe this terminal from its origin.',
    source_gap: 'The Runtime cannot prove continuous terminal state across a source gap.',
    tail_evicted: 'The bytes needed after the checkpoint are no longer retained.',
    checkpoint_too_large: 'The terminal checkpoint exceeds the Runtime size limit.',
    invalid_checkpoint: 'The Runtime could not validate the terminal checkpoint.'
  }
  const detail = absence.duringReconnect
    ? 'Terminal state could not be continued across the disconnection. The existing display may be incomplete.'
    : 'Retained bytes remain readable. Earlier history and input modes are unconfirmed.'
  return {
    completed: false,
    agentViability: agentViabilityFromProcessState(processState),
    step: {
      label: 'Restoring terminal state',
      degradedMode: `${reasons[absence.reason]} ${detail}${liveInputAvailable ? ' Live input remains available.' : ''}`,
      restore: 'Reopening retries the Runtime checkpoint. Lost origin or evicted bytes cannot be reconstructed from a later repaint.'
    }
  }
}

export function terminalReplayGeometryOutcome(unknown: boolean, processState: AgentMuxRunState, parserIssue?: 'grid' | 'unicode' | null): StepOutcome {
  if (!unknown && !parserIssue) return { completed: true }
  const detail = parserIssue === 'grid' ? 'The display parser cannot represent the original terminal size. Cell positions are unconfirmed.'
    : parserIssue === 'unicode' ? 'The configured Unicode width table is unavailable. Cell widths are unconfirmed.'
    : 'Retained output may have an incorrect layout because its size is unknown.'
  const restore = parserIssue === 'grid' ? 'Reopen the terminal to restore a checkpoint at a supported size.'
    : parserIssue === 'unicode' ? 'Reopen the terminal to retry Unicode width initialization.'
    : 'Viewport synchronization requests a repaint of the current screen. Resize the pane to retry; historical layout cannot be confirmed.'
  return {
    completed: false,
    agentViability: agentViabilityFromProcessState(processState),
    step: {
      label: 'Confirming replay geometry',
      degradedMode: `The terminal remains available. ${detail}`,
      restore
    }
  }
}

export function terminalViewportSyncOutcome(failed: boolean, processState: AgentMuxRunState): StepOutcome {
  if (!failed) return { completed: true }
  return {
    completed: false,
    agentViability: agentViabilityFromProcessState(processState),
    step: {
      label: 'Synchronizing terminal size',
      degradedMode: 'The terminal remains available, but the Runtime has not confirmed the requested screen size.',
      restore: 'Resize the pane or return to this tab to retry. This notice clears when the Runtime confirms the resize.'
    }
  }
}

/** A history read is optional recovery work; it cannot hold a healthy live pane indefinitely. */
export function boundedTerminalHistoryRead(read: Promise<SessionReplayResult>): Promise<SessionReplayResult> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Retained history read timed out; Runtime history availability is unknown.')), TERMINAL_REVEAL_DEADLINE_MS)
    // Keep rejection observed after the deadline. Core owns the transient Attachment's cleanup;
    // RuntimeController refuses another read for this Run until this operation actually settles.
    void read.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

/**
 * Crosses the replay-to-live boundary in one fixed order. Gap redraw is last:
 * a TUI repaint must not race retained replay or the startup live buffer.
 */
export async function finishTerminalReplayRecovery(options: {
  gap: boolean
  canControlRun: boolean
  startLiveSynchronization(): Promise<void>
  releaseLiveOutput(): Promise<void>
  finishReplay(): void
  redrawCurrentScreen(): Promise<boolean>
  onRedrawError?(error: unknown): void
  onRecoveryError?(error: unknown): void
}): Promise<boolean> {
  // Release the startup buffer before resize/fit. Resize crosses the same per-Run
  // serialization boundary as attach; waiting for it first can leave a visible but
  // permanently frozen terminal when that optional sync is the step that stalled.
  try {
    await options.releaseLiveOutput()
  } catch (error) {
    options.onRecoveryError?.(error)
  } finally {
    // The startup bytes were rendered at the attachment's size too. Unlock only after their
    // drain settles, including failed drains and historical Runs that cannot resize a PTY.
    options.finishReplay()
  }
  if (options.canControlRun) {
    try {
      await options.startLiveSynchronization()
    } catch (error) {
      // Attach and replay already succeeded. A viewport-sync failure is a local
      // recovery degradation, not an attach failure and must not replace the pane.
      options.onRecoveryError?.(error)
    }
  }
  if (!options.gap || !options.canControlRun) return false
  try {
    return await options.redrawCurrentScreen()
  } catch (error) {
    options.onRedrawError?.(error)
    return false
  }
}

/** A skipped interval belongs to this live attachment. Never append a late repair at the live tail. */
export type TerminalHistoryRead = {
  afterByte: number
  throughByte: number
  pending?: boolean
  failure?: string
  page?: { start: number; end: number; text: string }
  decoder?: TextDecoder
  firstAvailableByte?: number
}

/** Show a bounded slice of original output without running it through the live VT parser. */
export function terminalHistoryPage(
  range: TerminalHistoryRead, result: SessionReplayResult, runId: string
): TerminalHistoryRead {
  const after = range.page?.end ?? range.firstAvailableByte ?? range.afterByte
  const floor = result.gap?.firstAvailableByte
  if (result.gap && (result.gap.requestedAfterByte !== after || floor === undefined || !Number.isSafeInteger(floor) || floor <= after)) {
    return { ...range, pending: false, failure: 'The history boundary could not be verified.' }
  }
  const start = floor ?? after
  const firstAvailableByte = floor ?? range.firstAvailableByte
  const next = { afterByte: range.afterByte, throughByte: range.throughByte,
    ...(firstAvailableByte === undefined ? {} : { firstAvailableByte }) }
  if (start >= range.throughByte || (floor !== undefined && !result.replay.length)) return next
  const through = Math.min(range.throughByte, start + TERMINAL_REPLAY_BATCH_BYTES)
  for (const chunk of result.replay) {
    if (chunk.startByte >= through) break
    if (chunk.runId !== runId || !Number.isSafeInteger(chunk.startByte) || !Number.isSafeInteger(chunk.endByte) ||
        chunk.endByte - chunk.startByte !== chunk.dataBytes.byteLength) {
      return { ...range, pending: false, failure: 'The original Run and output range could not be verified.' }
    }
  }
  const part = composeTerminalLiveOutputWrite(result.replay, start, through)
  if (part.gap || part.cursor <= start) {
    return { ...range, pending: false, failure: 'No continuous output was returned. Try again.' }
  }
  // Only advance the decoder after verifying the original byte range. A gap breaks UTF-8 continuity.
  const decoder = (floor === undefined && range.decoder) || new TextDecoder()
  const stream = part.cursor < range.throughByte
  const text = decoder.decode(part.dataBytes, { stream })
  return { ...next, ...(stream ? { decoder } : {}), page: { start, end: part.cursor, text } }
}

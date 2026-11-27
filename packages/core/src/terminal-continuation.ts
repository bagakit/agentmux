import { interleaveTerminalReplay } from '@agentmux/terminal-semantics'
import { AgentMuxError } from './errors.js'
import type {
  AgentMuxRun,
  AgentMuxRunAttachmentRequest,
  AgentMuxRunDataEvent,
  AgentMuxTerminalCheckpoint,
  AgentMuxTerminalContinuation,
  AgentMuxTerminalResize,
  AgentMuxTerminalReadPosition
} from './types.js'

export type AgentMuxTerminalContinuationStep =
  | { type: 'restore'; checkpoint: AgentMuxTerminalCheckpoint; restoreBytes: Uint8Array }
  | { type: 'data'; startByte: number; endByte: number; dataBytes: Uint8Array }
  | { type: 'read-position'; position: AgentMuxTerminalReadPosition }
  | ({ type: 'resized' } & AgentMuxTerminalResize)

const invalidContinuation = (): never => {
  throw new AgentMuxError('Terminal continuation has inconsistent byte or geometry ordering.', 'CTXMUX_EVENT_INVALID')
}
function continuationRecord(value: unknown, fields: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    fields.some(key => !Object.hasOwn(value, key)) ||
    Object.keys(value).some(key => !fields.includes(key) && !optional.includes(key))) return invalidContinuation()
  return value as Record<string, unknown>
}
function continuationCursor(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) return invalidContinuation()
  return value as number
}
function continuationSize(value: unknown): void {
  const size = continuationRecord(value, ['cols', 'rows'])
  for (const axis of ['cols', 'rows']) {
    const amount = continuationCursor(size[axis])
    if (amount < 1 || amount > 0xffff) invalidContinuation()
  }
}

function terminalReadPosition(value: unknown): AgentMuxTerminalReadPosition {
  const position = continuationRecord(value, ['seedId', 'throughByte', 'resizeRevision'])
  if (typeof position.seedId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(position.seedId)) return invalidContinuation()
  return { seedId: position.seedId, throughByte: continuationCursor(position.throughByte), resizeRevision: continuationCursor(position.resizeRevision) }
}

export function parseTerminalAttachmentRequest(value: unknown): AgentMuxRunAttachmentRequest {
  if (value === 'raw' || value === 'terminal') return value
  try {
    const request = continuationRecord(value, ['kind'], ['position'])
    if (request.kind === 'terminal-read') return request.position === undefined
      ? { kind: 'terminal-read' }
      : { kind: 'terminal-read', position: terminalReadPosition(request.position) }
  } catch (error) {
    if (!(error instanceof AgentMuxError)) throw error
  }
  throw new AgentMuxError('Invalid terminal Attachment request.', 'INVALID_CONTROL_REQUEST')
}

/** An absent auxiliary observation does not invalidate the original Run's bytes or geometry. */
export function terminalCheckpointHistoryPolicy(checkpoint: AgentMuxTerminalCheckpoint): NonNullable<AgentMuxTerminalCheckpoint['historyPolicy']> {
  if (!Object.hasOwn(checkpoint, 'historyPolicy')) return { status: 'unavailable',
    message: 'The original Core producer did not provide a terminal history policy observation. Refresh the original Session to confirm it.' }
  const policy = checkpoint.historyPolicy
  if (policy?.status === 'observed') {
    continuationRecord(policy, ['status', 'scrollbackRows'])
    continuationCursor(policy.scrollbackRows)
  } else {
    const unavailable = continuationRecord(policy, ['status', 'message'])
    if (unavailable.status !== 'unavailable' || typeof unavailable.message !== 'string' || !unavailable.message) invalidContinuation()
  }
  return policy!
}

/** Check the synthetic seed before an emulator mutates its grid or history policy. */
export function assertTerminalCheckpointRestore(checkpoint: AgentMuxTerminalCheckpoint, restoreBytes: Uint8Array): void {
  continuationSize(checkpoint.size)
  continuationSize(checkpoint.restoreSize)
  const prefix = continuationCursor(checkpoint.resizeAfterRestoreBytes)
  if (!(restoreBytes instanceof Uint8Array) || prefix > restoreBytes.byteLength) invalidContinuation()
  if (checkpoint.restoreScrollbackRows !== null) continuationCursor(checkpoint.restoreScrollbackRows)
}

/** Validate the original Attachment DTO at another client boundary. */
export function parseTerminalContinuation(value: unknown, snapshot: {
  run: Pick<AgentMuxRun, 'runId' | 'latestOutputBytes'>; resizeRevision: number
}): AgentMuxTerminalContinuation {
  const latest = continuationCursor(snapshot.run.latestOutputBytes)
  const revision = continuationCursor(snapshot.resizeRevision)
  if (!value || typeof value !== 'object') return invalidContinuation()
  const kind = (value as { type?: unknown }).type
  if (kind === 'not-requested') continuationRecord(value, ['type'])
  else if (kind === 'unknown' || kind === 'unavailable') {
    const terminal = continuationRecord(value, ['type', 'reason'])
    if (typeof terminal.reason !== 'string' || !['origin_unknown', 'source_gap', 'tail_evicted', 'checkpoint_too_large', 'invalid_checkpoint'].includes(terminal.reason)) invalidContinuation()
  } else if (kind === 'basic-vt') {
    const terminal = continuationRecord(value, ['type', 'checkpoint', 'restoreBytes', 'resizes'])
    const checkpoint = continuationRecord(terminal.checkpoint, ['runId', 'throughByte', 'resizeRevision', 'size', 'restoreSize', 'restoreScrollbackRows', 'resizeAfterRestoreBytes'], ['historyPolicy', 'readPosition'])
    let throughByte = continuationCursor(checkpoint.throughByte), currentRevision = continuationCursor(checkpoint.resizeRevision)
    if (checkpoint.runId !== snapshot.run.runId || throughByte > latest ||
      !(terminal.restoreBytes instanceof Uint8Array) || terminal.restoreBytes.byteLength < 1 ||
      terminal.restoreBytes.byteLength > 32 * 1024 * 1024 || !Array.isArray(terminal.resizes) || terminal.resizes.length > 1024) return invalidContinuation()
    const restore = checkpoint as AgentMuxTerminalCheckpoint
    assertTerminalCheckpointRestore(restore, terminal.restoreBytes)
    terminalCheckpointHistoryPolicy(restore)
    if (checkpoint.readPosition !== undefined) {
      const position = terminalReadPosition(checkpoint.readPosition)
      if (position.throughByte < throughByte || position.throughByte > latest ||
        position.resizeRevision < currentRevision || position.resizeRevision > revision) invalidContinuation()
    }
    for (const item of terminal.resizes) {
      const resize = continuationRecord(item, ['throughByte', 'resizeRevision', 'size'])
      const at = continuationCursor(resize.throughByte), nextRevision = continuationCursor(resize.resizeRevision)
      continuationSize(resize.size)
      if (at < throughByte || at > latest || nextRevision !== currentRevision + 1) invalidContinuation()
      throughByte = at; currentRevision = nextRevision
    }
    if (currentRevision !== revision) invalidContinuation()
  } else return invalidContinuation()
  return value as AgentMuxTerminalContinuation
}

/**
 * The two clients of this ordering are xterm views and Provider screen observations.
 * The Runtime owns every fact; this iterator only interleaves its original bytes and resizes.
 * Synthetic restore bytes have their own step and never enter an output byte range.
 */
export function* terminalContinuationSteps(snapshot: {
  run: Pick<AgentMuxRun, 'runId' | 'latestOutputBytes'>
  terminal: AgentMuxTerminalContinuation
  replay: readonly Pick<AgentMuxRunDataEvent, 'startByte' | 'endByte' | 'dataBytes'>[]
  resizeRevision: number
}): Generator<AgentMuxTerminalContinuationStep> {
  const terminal = parseTerminalContinuation(snapshot.terminal, snapshot)
  if (terminal.type !== 'basic-vt') {
    for (const chunk of snapshot.replay) yield { type: 'data', ...chunk }
    return
  }
  const { checkpoint, resizes } = terminal
  yield { type: 'restore', checkpoint, restoreBytes: terminal.restoreBytes }
  if (!checkpoint.readPosition) {
    const endByte = yield* interleaveTerminalReplay(checkpoint.throughByte, snapshot.replay, resizes, invalidContinuation)
    if (endByte !== snapshot.run.latestOutputBytes) invalidContinuation()
    return
  }
  const replay = interleaveTerminalReplay(checkpoint.throughByte, snapshot.replay, resizes, invalidContinuation)
  let pending: AgentMuxTerminalReadPosition | undefined = checkpoint.readPosition
  let atByte = checkpoint.throughByte, revision = checkpoint.resizeRevision
  const mark = (): AgentMuxTerminalContinuationStep | undefined => {
    if (pending?.throughByte !== atByte || pending.resizeRevision !== revision) return undefined
    const position = pending
    pending = undefined
    return { type: 'read-position', position }
  }
  let boundary = mark()
  if (boundary) yield boundary
  let item = replay.next()
  while (!item.done) {
    const step = item.value
    if (step.type === 'resized') {
      yield step
      atByte = step.throughByte
      revision = step.resizeRevision
    } else {
      if (pending && pending.resizeRevision === revision && step.startByte < pending.throughByte && pending.throughByte < step.endByte) {
        const split = pending.throughByte - step.startByte
        yield { ...step, endByte: pending.throughByte, dataBytes: step.dataBytes.subarray(0, split) }
        atByte = pending.throughByte
        boundary = mark()
        if (boundary) yield boundary
        yield { ...step, startByte: atByte, dataBytes: step.dataBytes.subarray(split) }
      } else yield step
      atByte = step.endByte
    }
    boundary = mark()
    if (boundary) yield boundary
    item = replay.next()
  }
  if (pending) invalidContinuation()
  const endByte = item.value
  if (endByte !== snapshot.run.latestOutputBytes) invalidContinuation()
}

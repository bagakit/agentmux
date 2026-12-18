import type { AgentMuxError } from './errors.js'
import type {
  AgentMuxAttachmentGapObservation, AgentMuxNativeService, AgentMuxOutputGapCauses,
  AgentMuxTerminalReplyProfile, AgentMuxTerminalReplyProjection
} from './types.js'

export type CtxmuxAdapterRun = {
  runId: string
  lifecycleOperationId: string | null
  managedHookNode?: string
  program: string | null
  args: readonly string[]
  workspacePath: string | null
  pid: number | null
  state:
    | { type: 'running' }
    | { type: 'exited'; code: number; signal: string | null }
    | { type: 'interrupted'; reason: string }
  /**
   * Owner-confirmed live PTY size, or `null` when no owner can confirm one.
   * This is `RunInfo.current_size`, never `RunSpec.size`.
   *
   * `null` is a real answer, not a missing one: a tmux-backed Run whose pane ctxmux only observes, or
   * a historical Run recovered without a live PTY. Consumers that compare a rendered screen for strict
   * equality must refuse to run on `null` rather than substitute a guess — see `screen-evidence.ts`,
   * where it becomes `TERMINAL_SIZE_UNKNOWN`.
   */
  cols: number | null
  rows: number | null
  latestOutputBytes: number
  firstAvailableByte: number
  acceptedInputBytes: number | null
  nativeService: AgentMuxNativeService | null
  terminalReplyProfile?: AgentMuxTerminalReplyProfile
}

export type CtxmuxAdapterDataEvent = {
  type: 'data'
  runId: string
  startByte: number
  endByte: number
  data: string
  dataBytes: Uint8Array
  terminalReplies?: AgentMuxTerminalReplyProjection
}

export type CtxmuxAdapterExitEvent = {
  type: 'exit'
  runId: string
  state: CtxmuxAdapterRun['state']
  observedAt: number
}

export type CtxmuxAdapterGapEvent = {
  type: 'gap'
  runId: string
  latestOutputBytes: number
  causes: AgentMuxOutputGapCauses
  observation: AgentMuxAttachmentGapObservation
}

export type CtxmuxAdapterResizedEvent = {
  type: 'resized'
  runId: string
  cols: number
  rows: number
  throughByte: number
  resizeRevision: number
}

export type CtxmuxAdapterEvent =
  | CtxmuxAdapterDataEvent
  | CtxmuxAdapterExitEvent
  | CtxmuxAdapterGapEvent
  | CtxmuxAdapterResizedEvent
  | { type: 'service'; runId: string; nativeService: AgentMuxNativeService; observedAt: number }
  | ({ type: 'attachment-state'; runId: string; afterByte: number } &
    ({ state: 'unavailable'; error: AgentMuxError } | { state: 'restored' }))
  | ({ type: 'endpoint-unconfirmed' } & CtxmuxEndpointObservation)

export type CtxmuxEndpointObservation = { runId: string; error: AgentMuxError }

export type CtxmuxAdapterObservationEvent =
  | CtxmuxAdapterEvent
  | { type: 'error'; runId: string; error: AgentMuxError }

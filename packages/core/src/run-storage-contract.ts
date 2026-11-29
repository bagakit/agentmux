import type { AgentMuxRunRef, AgentMuxRuntimeIdentity } from './types.js'
import type { AgentMuxStorageFailure } from './errors.js'

export type AgentMuxRunStorageFacts = {
  memory: { firstAvailableByte: number; latestOutputByte: number }
  /** Sampled owner watermarks; an unknown commit may have put disk ahead of confirmedByte. */
  persistence: null | { firstFailure: string | null; storageFailure: AgentMuxStorageFailure | null; actorStopped: boolean; queuedAppendCommands: number;
    offeredByte: number; confirmedByte: number }
  policy: { memoryPerRunBytes: number; memorySharedBytes: number; replayPerRunBytes: number;
    replaySharedBytes: number; databaseBytes: number; walCheckpointBytes: number;
    terminalHistoryRows: number; terminalCheckpointBytes: number }
}
export type AgentMuxRunStorageObservation = {
  run: AgentMuxRunRef; runtime: AgentMuxRuntimeIdentity; observedAt: number
} & ({ status: 'observed'; storage: AgentMuxRunStorageFacts } |
  { status: 'unsupported'; message: string })

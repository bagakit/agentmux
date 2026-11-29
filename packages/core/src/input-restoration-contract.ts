export type SessionInputRestorePreparation = {
  sourcePath: string
  /** A fresh private staging directory. It is never the original live namespace. */
  stagingPath: string
  operationId: string
  expectedIncarnation: string
}
export type RestoredInputSelector = { agentSessionId: string; operationId?: string; reason: string }
export type SessionInputRestorePrepared =
  | { state: 'unavailable'; selectors: RestoredInputSelector[] }
  | { state: 'prepared'; file: string; incarnation: string; sourceVersion: number; inputEpoch: string; sourceSHA256: string;
      heldInitialInputs: number; heldFutureIntents: number }

export type MessageJournalRestorePreparation = {
  sourcePath: string; sourceMutexPath: string; stagingPath: string; operationId: string; expectedIncarnation: string
}

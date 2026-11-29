/** Sensitive Host material. Retain privately and return unchanged only to its execution Host. */
export type PreparedRun = {
  createOperationId: string
  workspacePath: string
  /** Opaque Core-owned launch material, including sensitive Host environment. */
  launch: string
}

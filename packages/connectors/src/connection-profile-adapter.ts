import type { ConnectionConfig, ConnectionProfileGet, ConnectionProfileObservation } from '@agentmux/core/connections'

/** Current online observations only. Profile writes belong to the original Setup owner. */
export interface ConnectionProfileAdapter {
  /** The native API can identify a human application creator in its actor namespace. */
  readonly provesCreator?: true
  get(config: ConnectionConfig, revision: number, credential: string, signal?: AbortSignal, view?: ConnectionProfileGet['view']): Promise<ConnectionProfileObservation>
}

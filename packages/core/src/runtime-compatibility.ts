import {
  assertAgentMuxRuntimeCompatibility as assertCompatibility,
  inspectCompatibleAgentMuxRuntime as inspectRuntime
} from './ctxmux-run-adapter.js'
import type { AgentMuxRuntimeCompatibilityInput } from './types.js'

/** The listener reports both its live incarnation and its logical Runtime lineage. */
type ListenerIdentity = Omit<AgentMuxRuntimeCompatibilityInput, 'runtimeIdPersistence' | 'capabilities'> & {
  daemonInstanceId: string
  runtimeId: string
  runtimeIdPersistence: 'daemon' | 'state_dir'
  capabilities: Record<string, number>
}

/** Validate an already-observed listener; this performs no connection or lifecycle action. */
export const assertAgentMuxRuntimeCompatibility: (runtime: AgentMuxRuntimeCompatibilityInput) => void =
  assertCompatibility

/** Inspect the current listener without borrowing its activation or Run authority. */
export const inspectCompatibleAgentMuxRuntime: (
  signal: AbortSignal,
  environment?: Readonly<Record<string, string | undefined>>
) => Promise<ListenerIdentity | null> = inspectRuntime

import type { AgentSessionHistoryDescriptor, AgentSessionHistoryMetadata } from '@agentmux/core'
import { nativeSourceKey } from '../../../shared/agent-native-source'

type Binding = Pick<AgentSessionHistoryMetadata, 'providerId' | 'executorId' | 'workspacePath' | 'nativeHandle' | 'observedNativeHandle'>

/** Scope a location observation to its exact saved source, independently of Run activity. */
export function originalSessionBindingKey(source: Binding): string {
  const saved = nativeSourceKey(source)
  const observed = source.observedNativeHandle && nativeSourceKey({ nativeHandle: source.observedNativeHandle })
  return JSON.stringify([source.providerId, source.executorId, source.workspacePath, saved, observed !== saved ? observed : undefined])
}

/** Expire all observations for this binding together while retaining its saved history. */
export function withoutOriginalSessionCheck<T extends AgentSessionHistoryDescriptor>(source: T) {
  const { originalSession: _, originalSessionGzip: _gzip, ...saved } = source
  return saved
}

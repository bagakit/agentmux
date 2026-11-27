import type { AgentMuxRuntimeFence, RecoveryGeneration, RecoveryRetentionPlan, RecoveryRetentionPolicy, RecoveryRetentionResult,
  RecoveryStatus, StorageRecoveryParamsMap } from '@agentmux/core'

export type DesktopStorageRetentionApi = {
  inspect(owner?: AgentMuxRuntimeFence): Promise<{ owner: AgentMuxRuntimeFence; policy: RecoveryRetentionPolicy }>
  preview(owner: AgentMuxRuntimeFence, input: StorageRecoveryParamsMap['storage.retention.preview']): Promise<RecoveryRetentionPlan>
  apply(owner: AgentMuxRuntimeFence, input: StorageRecoveryParamsMap['storage.retention.apply']): Promise<RecoveryRetentionResult>
}

export type DesktopStorageRecoveryPoint = Pick<RecoveryGeneration, 'generationId' | 'createdAt' | 'memberCount' | 'gaps'>

/** The local Host fence and the facts the recovery notification displays. */
export type DesktopStorageRecoveryRead = {
  owner: AgentMuxRuntimeFence
  status: Pick<RecoveryStatus, 'state' | 'issue'> & { lastGeneration: DesktopStorageRecoveryPoint | null }
}

export function projectStorageRecoveryRead(owner: AgentMuxRuntimeFence, { state, issue, lastGeneration }: RecoveryStatus): DesktopStorageRecoveryRead {
  return { owner, status: { state, issue, lastGeneration: lastGeneration && {
    generationId: lastGeneration.generationId,
    createdAt: lastGeneration.createdAt,
    memberCount: lastGeneration.memberCount,
    gaps: lastGeneration.gaps
  } } }
}

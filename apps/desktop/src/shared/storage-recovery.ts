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

export function projectStorageRecoveryRead(owner: AgentMuxRuntimeFence, { state, issue, pending, lastGeneration }: RecoveryStatus): DesktopStorageRecoveryRead {
  return { owner, status: { state, issue, lastGeneration: lastGeneration && {
    generationId: lastGeneration.generationId,
    createdAt: lastGeneration.createdAt,
    memberCount: lastGeneration.memberCount,
    // Scheduled work needs no retry action. Inspection still exposes the full cut.
    gaps: pending || state === 'capturing' ? lastGeneration.gaps.filter(gap => gap.code !== 'RECOVERY_CAPTURE_PENDING') : lastGeneration.gaps
  } } }
}

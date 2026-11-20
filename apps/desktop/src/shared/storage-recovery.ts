import type { AgentMuxRuntimeFence, RecoveryGeneration, RecoveryStatus } from '@agentmux/core'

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

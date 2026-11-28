import type { AgentMuxRpcParams, AgentMuxRpcResult, AgentMuxRuntimeFence } from '@agentmux/core'

export const WORKBENCH_RECOVERY_SELECTOR = { sourceId: 'desktop.workbench', memberId: 'desktop.user-state/document' } as const

export type WorkbenchRecoveryDocument = {
  availability: 'present' | 'missing' | 'unconfirmed'
  state: 'admitted' | 'empty' | 'unconfirmed'
  fileName?: 'workbench-user-state.sqlite' | 'workbench-user-state.json'
  canRestore: boolean
  canRebuild?: true
  issue: string | null
  checkedAt: number
}

export type WorkbenchRecoveryCandidate = typeof WORKBENCH_RECOVERY_SELECTOR & {
  generationId: string
  manifestHash: string
  createdAt: number
  kind: 'file'
  verification: 'manifest-only' | 'members' | 'unconfirmed'
}

export type WorkbenchRecoveryDiagnostic = {
  document: WorkbenchRecoveryDocument
  inventory: { state: 'available'; owner: AgentMuxRuntimeFence; candidates: WorkbenchRecoveryCandidate[]; complete: boolean }
    | { state: 'unavailable'; issue: string }
}

export type WorkbenchRecoveryRequest = {
  owner: AgentMuxRuntimeFence
  generationId: string
  manifestHash: string
  operationId: string
}

export type WorkbenchRecoveryResult = Omit<WorkbenchRecoveryRequest, 'owner'> & {
  state: 'prepared' | 'applying' | 'complete' | 'unavailable' | 'unknown'
  item: (typeof WORKBENCH_RECOVERY_SELECTOR & {
    state: 'missing' | 'same' | 'retained-current' | 'unavailable' | 'restored' | 'unknown'; code?: string
  }) | null
  readback: { state: 'pending' } | { state: 'confirmed'; checkedAt: number } | { state: 'unconfirmed'; checkedAt: number; issue: string }
  issue: string | null
}

export type DesktopWorkbenchRecoveryApi = {
  inspect(): Promise<WorkbenchRecoveryDiagnostic>
  prepare(input: WorkbenchRecoveryRequest): Promise<WorkbenchRecoveryResult>
  apply(input: WorkbenchRecoveryRequest): Promise<WorkbenchRecoveryResult>
  check(input: WorkbenchRecoveryRequest): Promise<WorkbenchRecoveryResult>
  rebuild(owner: AgentMuxRuntimeFence): Promise<WorkbenchRebuildResult>
}

export type DesktopSigningRecoveryApi = {
  signingInspect(input: AgentMuxRpcParams<'storage.signing.inspect'>): Promise<AgentMuxRpcResult<'storage.signing.inspect'>>
  signingReplace(input: AgentMuxRpcParams<'storage.signing.replace'>): Promise<AgentMuxRpcResult<'storage.signing.replace'>>
}

export type WorkbenchRebuildResult = { state: 'created'; checkedAt: number }
  | { state: 'unavailable' | 'unconfirmed'; issue: string }

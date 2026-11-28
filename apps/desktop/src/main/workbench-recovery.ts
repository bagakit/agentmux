import { AgentMuxError, type AgentMuxRpcResult, type AgentMuxRuntimeFence } from '@agentmux/core'
import { WORKBENCH_RECOVERY_SELECTOR, type DesktopWorkbenchRecoveryApi, type WorkbenchRecoveryDiagnostic,
  type WorkbenchRecoveryRequest, type WorkbenchRecoveryResult, type WorkbenchRebuildResult } from '../shared/workbench-recovery.js'
import type { RuntimeController } from './runtime-controller.js'
import type { WorkbenchUserStateStore } from './workbench-user-state.js'
import { recoveryUnavailable, workbenchRecoveryIssue } from './workbench-recovery-restore.js'

type Observation = AgentMuxRpcResult<'storage.restore.inspect'>['operation']
type Store = Pick<WorkbenchUserStateStore, 'inspectRecoveryDocument' | 'confirmRecoveredDocument' | 'rebuildMissingDocument'>
const selection = WORKBENCH_RECOVERY_SELECTOR
const exactMember = (member: { sourceId: string; memberId: string }) =>
  member.sourceId === selection.sourceId && member.memberId === selection.memberId
const issueFrom = (error: unknown, fallback: string) => workbenchRecoveryIssue((error as NodeJS.ErrnoException)?.code, fallback)

function isOwner(value: unknown): value is AgentMuxRuntimeFence {
  const owner = value as Partial<AgentMuxRuntimeFence> | null
  return Boolean(owner && typeof owner === 'object' && Object.keys(owner).every(key => key === 'runtimeId' || key === 'ownerInstanceId') &&
    typeof owner.runtimeId === 'string' && owner.runtimeId.trim() && typeof owner.ownerInstanceId === 'string' && owner.ownerInstanceId.trim())
}

function parseRequest(value: unknown): WorkbenchRecoveryRequest {
  const request = value as Partial<WorkbenchRecoveryRequest> | null
  const owner = request?.owner
  if (!request || typeof request !== 'object' || Object.keys(request).some(key => !['owner', 'operationId', 'generationId', 'manifestHash'].includes(key)) ||
      !isOwner(owner) ||
      typeof request.operationId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(request.operationId) ||
      typeof request.generationId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(request.generationId) ||
      typeof request.manifestHash !== 'string' || !/^[a-f0-9]{64}$/u.test(request.manifestHash)) {
    throw new AgentMuxError('Choose the original local workbench recovery point and operation.', 'INVALID_CONTROL_REQUEST')
  }
  return { owner: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId },
    operationId: request.operationId, generationId: request.generationId, manifestHash: request.manifestHash }
}

function pending(input: WorkbenchRecoveryRequest, state: 'unavailable' | 'unknown', issue: string): WorkbenchRecoveryResult {
  return { operationId: input.operationId, generationId: input.generationId, manifestHash: input.manifestHash,
    state, item: null, readback: { state: 'pending' }, issue }
}

/** The existing local Runtime is the recovery owner. Settings supplies only original references and explicit confirmation. */
export function createWorkbenchRecoveryApi(runtime: Pick<RuntimeController, 'callOriginalLocalStorage'>, store: Store) {
  const project = async (input: WorkbenchRecoveryRequest, operation: Observation, readback: boolean): Promise<WorkbenchRecoveryResult> => {
    const { operationId, generationId, manifestHash, state } = operation, item = operation.items[0]
    if (operationId !== input.operationId || generationId !== input.generationId || manifestHash !== input.manifestHash ||
        operation.items.length !== 1 || !item || !exactMember(item)) {
      return pending(input, 'unavailable', 'DESKTOP_RECOVERY_OPERATION_MISMATCH')
    }
    const result: WorkbenchRecoveryResult = { operationId, generationId, manifestHash, state,
      item: { ...selection, state: item.state, ...(item.code ? { code: workbenchRecoveryIssue(item.code, 'DESKTOP_RECOVERY_ITEM_UNCONFIRMED') } : {}) },
      readback: { state: 'pending' }, issue: null }
    if (readback && state === 'complete' && (item.state === 'restored' || item.state === 'same')) {
      try {
        await store.confirmRecoveredDocument()
        result.readback = { state: 'confirmed', checkedAt: Date.now() }
      } catch (error) {
        result.readback = { state: 'unconfirmed', checkedAt: Date.now(), issue: issueFrom(error, 'DESKTOP_RECOVERY_READBACK_UNCONFIRMED') }
      }
    }
    return result
  }

  const inventory = async (expected?: AgentMuxRuntimeFence): Promise<WorkbenchRecoveryDiagnostic['inventory']> => {
    try {
      const { owner, result } = await runtime.callOriginalLocalStorage('storage.backup.list', expected ? { requireIdle: true } : {}, expected)
      return { state: 'available', owner, complete: result.complete, candidates: result.generations.flatMap(generation => {
        if (!generation.coverage?.some(member => exactMember(member) && member.kind === 'file')) return []
        return [{ ...selection, kind: 'file', generationId: generation.generationId, manifestHash: generation.manifestHash,
          createdAt: generation.createdAt, verification: generation.verification ?? 'unconfirmed' }]
      }) }
    } catch (error) {
      return { state: 'unavailable', issue: issueFrom(error, 'DESKTOP_RECOVERY_INVENTORY_UNCONFIRMED') }
    }
  }

  const inspectOperation = (input: WorkbenchRecoveryRequest, readReconnectedOwner?: true) =>
    runtime.callOriginalLocalStorage('storage.restore.inspect', { operationId: input.operationId }, input.owner, readReconnectedOwner)

  return {
    async inspect() {
      const [document, points] = await Promise.all([store.inspectRecoveryDocument(), inventory()])
      return { document, inventory: points }
    },
    async rebuild(owner: AgentMuxRuntimeFence, assertCurrent?: () => void): Promise<WorkbenchRebuildResult> {
      if (!isOwner(owner) || !assertCurrent) throw new AgentMuxError('Confirm the original local workbench before creating it.', 'INVALID_CONTROL_REQUEST')
      try {
        const checkedAt = await store.rebuildMissingDocument(async () => {
          const points = await inventory(owner)
          if (points.state === 'unavailable') throw recoveryUnavailable(points.issue)
          if (points.candidates.length) throw recoveryUnavailable('DESKTOP_REBUILD_RECOVERY_POINT_AVAILABLE')
          if (!points.complete) throw recoveryUnavailable('DESKTOP_RECOVERY_INVENTORY_UNCONFIRMED')
        }, assertCurrent)
        return { state: 'created', checkedAt }
      } catch (error) {
        const issue = issueFrom(error, 'DESKTOP_REBUILD_RESULT_UNCONFIRMED')
        return { state: (error as { phase?: string })?.phase === 'after-replace' ? 'unconfirmed' : 'unavailable', issue }
      }
    },
    async prepare(value: WorkbenchRecoveryRequest) {
      const input = parseRequest(value)
      const document = await store.inspectRecoveryDocument()
      if (!document.canRestore) return pending(input, 'unavailable', document.issue ?? (
        document.availability === 'present' ? 'DESKTOP_RECOVERY_TARGET_PRESENT' : 'DESKTOP_DOCUMENT_ALREADY_OPEN'))
      try {
        const { operationId, generationId, manifestHash } = input
        const result = await runtime.callOriginalLocalStorage('storage.restore.preflight',
          { operationId, generationId, manifestHash, selectors: [selection] }, input.owner)
        return await project(input, result.result.operation, false)
      } catch (error) {
        return pending(input, 'unknown', issueFrom(error, 'DESKTOP_RECOVERY_PREPARATION_UNCONFIRMED'))
      }
    },
    async apply(value: WorkbenchRecoveryRequest, assertCurrent?: () => void) {
      const input = parseRequest(value)
      try {
        const { result: original } = await inspectOperation(input)
        const prepared = await project(input, original.operation, true)
        if (prepared.state !== 'prepared' || prepared.item?.state !== 'missing') return prepared
        assertCurrent?.()
        const result = await runtime.callOriginalLocalStorage('storage.restore.apply', { operationId: input.operationId }, input.owner)
        return await project(input, result.result.operation, true)
      } catch (error) {
        return pending(input, 'unknown', issueFrom(error, 'DESKTOP_RECOVERY_RESULT_UNCONFIRMED'))
      }
    },
    async check(value: WorkbenchRecoveryRequest) {
      const input = parseRequest(value)
      try {
        const { owner, result } = await inspectOperation(input, true)
        const receipt = await project(input, result.operation, true)
        if (receipt.state === 'prepared' && owner.ownerInstanceId !== input.owner.ownerInstanceId) {
          return { ...receipt, issue: 'RUNTIME_OWNER_CHANGED' }
        }
        return receipt
      } catch (error) {
        return pending(input, 'unknown', issueFrom(error, 'DESKTOP_RECOVERY_RESULT_UNCONFIRMED'))
      }
    }
  } satisfies DesktopWorkbenchRecoveryApi
}

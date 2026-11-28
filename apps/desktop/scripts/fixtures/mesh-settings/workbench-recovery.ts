import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { WORKBENCH_RECOVERY_SELECTOR, type DesktopWorkbenchRecoveryApi, type WorkbenchRecoveryRequest, type WorkbenchRecoveryResult } from '../../../src/shared/workbench-recovery'

/** Only the original Desktop port is controlled in the private visual fixture. */
export function installWorkbenchRecoveryScenario(scenario: string) {
  const owner = { runtimeId: 'studio-mac', ownerInstanceId: 'studio-instance' }
  const candidate = {
    ...WORKBENCH_RECOVERY_SELECTOR, generationId: 'workbench-generation-007', manifestHash: 'c4'.repeat(32),
    kind: 'file' as const, createdAt: Date.now() - 24 * 60 * 60 * 1000, verification: 'manifest-only' as const
  }
  const missing = scenario !== 'workbench-recovery-unknown'
  const uncovered = scenario === 'workbench-recovery-uncovered'
  let restored = false
  let prepared: WorkbenchRecoveryRequest | undefined
  let release: (() => void) | undefined
  function result(request: WorkbenchRecoveryRequest): WorkbenchRecoveryResult {
    return { generationId: request.generationId, manifestHash: request.manifestHash, operationId: request.operationId,
      state: restored ? 'complete' : 'prepared', item: { ...WORKBENCH_RECOVERY_SELECTOR, state: restored ? 'restored' : 'missing' },
      readback: restored ? { state: 'confirmed', checkedAt: Date.now() } : { state: 'pending' }, issue: null }
  }
  const recovery: DesktopWorkbenchRecoveryApi = {
    async inspect() {
      return {
        document: { availability: restored ? 'present' : missing ? 'missing' : 'unconfirmed',
          state: restored ? 'admitted' : 'unconfirmed', canRestore: missing && !restored,
          ...(uncovered && !restored ? { canRebuild: true } : {}),
          issue: restored ? null : 'DESKTOP_RECOVERY_SOURCE_UNCONFIRMED', checkedAt: Date.now() },
        inventory: missing ? { state: 'available', owner, complete: true, candidates: uncovered ? [] : [candidate] }
          : { state: 'unavailable', issue: 'RUNTIME_OWNER_UNAVAILABLE' }
      }
    },
    async prepare(request) {
      if (request.generationId !== candidate.generationId || request.manifestHash !== candidate.manifestHash) throw Error('Different recovery point')
      prepared = request
      return result(request)
    },
    async apply(request) {
      if (!prepared || prepared.operationId !== request.operationId) throw Error('Different recovery request')
      await new Promise<void>(resolve => { release = resolve })
      restored = true
      if (scenario === 'workbench-recovery-interrupted') throw Error('The recovery reply was interrupted. Check the original result.')
      return result(request)
    },
    async check(request) {
      if (!prepared || prepared.operationId !== request.operationId) throw Error('Different recovery request')
      return result(request)
    },
    async rebuild(expected) {
      if (!uncovered || expected.runtimeId !== owner.runtimeId || expected.ownerInstanceId !== owner.ownerInstanceId) throw Error('Different original owner')
      restored = true
      return { state: 'created', checkedAt: Date.now() }
    }
  }
  api.workbenchRecovery = recovery
  useAppStore.setState({ loading: false })
  Object.assign(window, { finishWorkbenchRecovery: () => release?.() })
}

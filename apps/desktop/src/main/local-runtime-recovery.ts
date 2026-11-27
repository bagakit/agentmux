import { connectAgentMuxRpc, defaultAgentMuxControlSocketPath, inspectInstalledRuntimeAddress,
  localDiagnosticFailure, type AgentMuxRuntimeOwnerIdentity } from '@agentmux/core'
import type { LocalRuntimeRecoveryStatus } from '../shared/contracts.js'

type ReadOwner = (runtimeId: string | undefined, signal: AbortSignal) => Promise<AgentMuxRuntimeOwnerIdentity>

/** Observe the saved local Host, or activate it through the ordinary connector on explicit retry. */
export function localRuntimeRecovery(location: { storePath: string; stateDirectory: string; socketPath?: string }) {
  const socketPath = location.socketPath ?? defaultAgentMuxControlSocketPath()
  let pending: Promise<LocalRuntimeRecoveryStatus> | undefined
  let retrying: Promise<LocalRuntimeRecoveryStatus> | undefined
  let lastCheck: { observedAt: number; result: LocalRuntimeRecoveryStatus } | null = null

  const readExistingOwner: ReadOwner = async (expectedRuntimeId, signal) => {
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    try { return (await rpc.call('runtime.owner.identity', expectedRuntimeId ? { expectedRuntimeId } : {}, { signal })).owner }
    finally { await rpc.dispose() }
  }

  async function check(read: ReadOwner, activate: boolean): Promise<LocalRuntimeRecoveryStatus> {
    let runtimeId: string | undefined
    let result: LocalRuntimeRecoveryStatus
    try {
      runtimeId = await inspectInstalledRuntimeAddress(location) ?? undefined
      const owner = await read(runtimeId, AbortSignal.timeout(activate ? 3000 : 750))
      result = owner.availability === 'connected' && (!runtimeId || owner.runtimeId === runtimeId)
        ? { state: activate || lastCheck?.result?.state === 'connecting' ? 'restored' : 'unchanged' }
        : { state: 'connecting', code: 'RUNTIME_OWNER_MISMATCH' }
    } catch (error) {
      const code = localDiagnosticFailure(error).codes[0]
      result = runtimeId || activate || lastCheck?.result?.state === 'connecting' || code !== 'CONTROL_UNAVAILABLE'
        ? { state: 'connecting', ...(code ? { code } : {}) } : null
    }
    lastCheck = { observedAt: Date.now(), result }
    return result
  }

  return {
    observe() {
      return retrying ?? (pending ??= check(readExistingOwner, false).finally(() => { pending = undefined }))
    },
    retry(openOriginal: ReadOwner) {
      return retrying ??= (async () => {
        await pending
        return await check(openOriginal, true)
      })().finally(() => { retrying = undefined })
    },
    lastCheck: () => lastCheck
  }
}

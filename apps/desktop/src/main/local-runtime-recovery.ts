import { AgentMuxError, connectAgentMuxRpc, defaultAgentMuxControlSocketPath, inspectLocalRuntimeFiles, inspectSemanticRuntimeIdentity,
  localDiagnosticFailure, probeSocketLiveness, restoreMissingSemanticIdentity, type AgentMuxRuntimeOwnerIdentity, type SemanticIdentityRecoveryResult } from '@agentmux/core'
import type { LocalRuntimeRecoveryStatus } from '../shared/contracts.js'

type ReadOwner = (runtimeId: string, signal: AbortSignal) => Promise<AgentMuxRuntimeOwnerIdentity>

/** Main owns the original local Store and the native file picker. No Renderer path is accepted. */
export function localRuntimeRecovery(location: { storePath: string; stateDirectory: string; socketPath?: string }) {
  let current: Promise<SemanticIdentityRecoveryResult> | undefined
  let selecting: Promise<SemanticIdentityRecoveryResult> | undefined
  let lastCheck: { observedAt: number; result: SemanticIdentityRecoveryResult } | null = null
  let unresolved: Extract<SemanticIdentityRecoveryResult, { code: string }> | null = null
  let identityObservation: Promise<void> | undefined
  let reconnect: { runtimeId?: string; confirmed?: true; observation?: Promise<LocalRuntimeRecoveryStatus> } | undefined
  const socketPath = location.socketPath ?? defaultAgentMuxControlSocketPath()
  const report = (error: unknown, picked = false): SemanticIdentityRecoveryResult => {
    const detail = (error as NodeJS.ErrnoException)?.code
    const code = typeof detail === 'string' && /^[A-Z0-9_-]+$/u.test(detail) ? detail : 'IDENTITY_RECOVERY_UNCONFIRMED'
    if (['IDENTITY_SOURCE_MISSING', 'IDENTITY_SOURCE_UNCONFIRMED',
      'RUNTIME_AUTHORITY_MISMATCH', 'AGENT_CREATION_AUTHORITY_INVALID'].includes(code))
      return { state: 'needs-backup', code: picked ? 'IDENTITY_BACKUP_UNVERIFIED' : code }
    return { state: 'blocked', code }
  }
  const run = (work: Promise<SemanticIdentityRecoveryResult>) => {
    const result = work.then(value => {
      if (value.state === 'needs-backup' || value.state === 'blocked') {
        unresolved = value
        reconnect = undefined
      } else if (value.state === 'restored' || (value.state === 'unchanged' && unresolved)) {
        unresolved = null
        reconnect = {}
      }
      lastCheck = { observedAt: Date.now(), result: value }
      return value
    }).finally(() => { if (current === result) current = undefined })
    current = result
    return result
  }
  const check = () => current ?? run(restoreMissingSemanticIdentity(location).catch(error => report(error)))
  const choose = (pick: () => Promise<string | null>) => {
    if (!selecting) {
      selecting = (async () => {
        const previous = await check()
        if (previous.state !== 'needs-backup') return previous
        const selected = await pick()
        if (!selected) return previous
        if (current) await current
        return await run(restoreMissingSemanticIdentity(location, selected).catch(error => report(error, true)))
      })().finally(() => { selecting = undefined })
    }
    return selecting
  }
  // Only original disk and transport facts can turn a failed read into a recovery action.
  async function observeAfterStorageFailure() {
    if (current || unresolved) return
    const observedCheck = lastCheck
    const observedReconnect = reconnect
    identityObservation ??= (async () => {
      const signal = AbortSignal.timeout(750)
      const [{ durableRuntimeId, priorNamespaceEvidence }, liveness] = await Promise.all([
        inspectLocalRuntimeFiles(location, undefined, signal),
        probeSocketLiveness(socketPath, signal)
      ])
      if (current || lastCheck !== observedCheck || reconnect !== observedReconnect) return
      if (durableRuntimeId.state === 'read' && durableRuntimeId.value === null &&
        priorNamespaceEvidence?.state === 'read' && priorNamespaceEvidence.value) {
        unresolved = { state: 'needs-backup', code: 'IDENTITY_SOURCE_MISSING' }
      } else if (durableRuntimeId.state === 'unavailable' && durableRuntimeId.codes.some(code =>
        ['IDENTITY_SOURCE_UNCONFIRMED', 'IDENTITY_SOURCE_CONFLICT', 'RUNTIME_AUTHORITY_MISMATCH'].includes(code))) {
        unresolved = { state: 'blocked', code: 'IDENTITY_TARGET_UNCONFIRMED' }
      }
      if (unresolved) reconnect = undefined
      else if (liveness === 'dead' && durableRuntimeId.state === 'read' && durableRuntimeId.value &&
        (!reconnect || reconnect.confirmed)) reconnect = { runtimeId: durableRuntimeId.value }
    })().finally(() => { identityObservation = undefined })
    await identityObservation
  }

  const readExistingOwner: ReadOwner = async (expectedRuntimeId, signal) => {
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    try { return (await rpc.call('runtime.owner.identity', { expectedRuntimeId }, { signal })).owner }
    finally { await rpc.dispose() }
  }
  async function observe(openOriginal?: ReadOwner): Promise<LocalRuntimeRecoveryStatus> {
    const pending = reconnect
    if (!pending) return unresolved ?? lastCheck?.result ?? null
    if (pending.confirmed) return { state: 'restored' }
    // An explicit action can borrow the normal Host activation, while a Settings
    // read only inspects the existing endpoint. Do not let a passive read swallow it.
    if (openOriginal && pending.observation) await pending.observation
    if (reconnect !== pending || pending.confirmed) return await observe()
    const read = openOriginal ?? readExistingOwner
    pending.observation ??= (async (): Promise<LocalRuntimeRecoveryStatus> => {
      try {
        const runtimeId = await inspectSemanticRuntimeIdentity(location)
        if (!runtimeId || pending.runtimeId && runtimeId !== pending.runtimeId) throw new AgentMuxError(
          'The original Runtime identity could not be confirmed after recovery.', 'RUNTIME_OWNER_MISMATCH')
        if (reconnect !== pending) return await observe()
        pending.runtimeId = runtimeId
        const owner = await read(runtimeId, AbortSignal.timeout(3000))
        if (owner.runtimeId !== runtimeId) throw new AgentMuxError('The original Runtime owner has changed.', 'RUNTIME_OWNER_MISMATCH')
        if (owner.availability === 'connected') {
          pending.confirmed = true
          return { state: 'restored' }
        }
        return { state: 'connecting' }
      } catch (error) {
        return { state: 'connecting', code: localDiagnosticFailure(error).codes[0] ?? 'UNCLASSIFIED_READ_FAILURE' }
      } finally { delete pending.observation }
    })()
    const result = await pending.observation
    return reconnect === pending ? result : await observe()
  }
  async function retry(openOriginal: ReadOwner) {
    await check()
    return await observe(openOriginal)
  }
  return { check, choose, observe, retry, observeAfterStorageFailure, lastCheck: () => lastCheck }
}

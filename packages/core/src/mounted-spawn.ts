import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { hostAgentCreationIntent } from './client.js'
import type { AgentMuxHostAgentCreateInput } from './client-contract.js'
import { agentCreationIntentDigest } from './agent-creation-authority.js'
import { parseAgentCreationFact } from './agent-session-codec.js'
import { parseCreationInspection } from './agent-creation-inspection.js'
import { resolveProjectionMembership, type AgentMessageProjectionPort } from './agent-message-projection.js'
import { AgentMuxError } from './errors.js'
import { parseHostExecutorInventory } from './executor-contract.js'
import { parseHostRouteIdentity } from './host-route.js'
import type { AgentMuxHostedInvocation } from './hosted-client-contract.js'
import { decodeHostedValue, hostedInvocationRequest } from './hosted-value.js'
import { mountedSpawnReceipt, type MountedSpawnInput, type MountedSpawnLookup } from './mounted-spawn-contract.js'
import type { AgentMuxRpcCorePort } from './public-rpc-service.js'
import { rpcRecord, rpcString } from './rpc-data.js'

type Sender = { client: AgentMuxRpcCorePort; agentSessionId: string; capability: string }
function unconfirmed(): never {
  throw new AgentMuxError('The original creation could not be confirmed. Inspect the same Runtime and operation before any further action.', 'AGENT_CREATION_UNCONFIRMED')
}

/** Only a signed, target-configured background creation crosses the mounted
 * connection. The Region chooses a Zone, never a command or an arbitrary path. */
export async function mountedSpawn(port: AgentMessageProjectionPort, sender: Sender,
  input: MountedSpawnInput | MountedSpawnLookup, signal?: AbortSignal) {
  const { expectedRuntimeId: runtimeId, operationId, regionId } = input
  const projection = await port.read({ kind: 'region', regionId }, signal)
  if (!projection || projection.fence.runtimeId !== runtimeId || projection.regions.length !== 1 ||
    projection.regions[0]?.displayRegionId !== regionId) throw new AgentMuxError(
    'Select the exact mounted Region and its original Runtime from app inspect.', 'RUNTIME_OWNER_MISMATCH')
  const source = await sender.client.agentCreationAuthority()
  if (source.runtimeId === runtimeId) throw new AgentMuxError('Select a different Runtime for mounted creation.', 'RUNTIME_OWNER_MISMATCH')
  // The same creator can recover the original across Run replacement. A changed
  // prompt or Executor must reach the same target operation for conflict checking.
  const createOperationId = 'mounted-' + createHash('sha256').update(JSON.stringify([source.runtimeId, sender.agentSessionId, operationId])).digest('hex')
  const resolved = 'executorId' in input ? await resolveProjectionMembership(port, 'region', projection, signal) : undefined
  const connection = resolved?.connection ?? await port.connect(projection.hostId, runtimeId, signal)
  if (connection.fence.runtimeId !== runtimeId) unconfirmed()
  const invoke = async (invocation: AgentMuxHostedInvocation) => {
    const { value } = await connection.rpc.call('runtime.invoke', hostedInvocationRequest(connection.fence, invocation),
      { runtimeFence: connection.fence, ...(signal ? { signal } : {}) })
    return decodeHostedValue(value)
  }
  const target = parseHostRouteIdentity(await invoke({ method: 'agentCreationAuthority', args: [] }))
  if (target.runtimeId !== runtimeId) unconfirmed()
  const receipt = (value: unknown, expected?: AgentMuxHostAgentCreateInput, delivery?: unknown) => {
    const child = parseCreationInspection(value, { createOperationId, ...(expected ? { agentSessionId: expected.agentSessionId } : {}) })
    const creation = child.kind === 'retired-agent' ? child.history?.creation : child.creation
    const by = creation?.createdBy, origin = creation?.initialMessageOrigin
    if (!creation || !creation.executorRevision || child.hostId !== 'local' || by?.owner.kind !== 'runtime' ||
      by.owner.runtimeId !== source.runtimeId || by.agentSessionId !== sender.agentSessionId ||
      origin?.source.runtimeId !== source.runtimeId || origin.source.agentSessionId !== sender.agentSessionId ||
      origin.source.runId !== by.run.runId || origin.verifiedBy.runtimeId !== source.runtimeId || origin.verifiedBy.keyFingerprint !== source.fingerprint ||
      origin.delegatedBy.fingerprint !== source.fingerprint || origin.delegatedBy.targetRuntimeId !== runtimeId ||
      expected && (child.kind !== 'agent' || child.workspacePath !== expected.workspacePath || child.executorId !== expected.executorId ||
        creation.executorRevision !== expected.executorRevision || creation.intentDigest !== expected.initialMessageAdmission?.target.intentDigest ||
        origin.proofFingerprint !== agentCreationIntentDigest(expected.initialMessageAdmission) ||
        by.run.runId !== expected.initialMessageAdmission?.source.runId)) unconfirmed()
    // A prompt can reach the Run even if saving its final receipt fails. Keep
    // the known child and first Run; only delivery metadata may differ.
    const current = expected ? parseAgentCreationFact(delivery) : creation
    const { initialPrompt, agentMuxContext: _currentContext, ...actual } = current
    const { initialPrompt: _savedPrompt, agentMuxContext: _savedContext, ...saved } = creation
    if (!isDeepStrictEqual(actual, saved)) unconfirmed()
    const pending = creation.persistence || creation.failure || !creation.createdRun || !isDeepStrictEqual(current, creation)
    const state = child.kind === 'retired-agent' ? 'retired' : child.kind === 'closed-agent-creation' ? 'closed' :
      child.kind === 'prepared-agent-creation' ? 'prepared' : pending ? 'unconfirmed' : 'created'
    return mountedSpawnReceipt({ operationId, runtimeId, createOperationId, agentSessionId: child.agentSessionId,
      runId: creation.createdRun?.runId ?? null, executorId: child.kind === 'retired-agent' ? child.history?.executorId ?? null : child.executorId, executorRevision: creation.executorRevision,
      state, initialPrompt, createdBy: by }, input, sender.agentSessionId)
  }
  if (!('executorId' in input)) return receipt(await invoke({ method: 'inspectAgentCreation', args: [{ createOperationId }] }))
  const zones = resolved?.catalog.zones.filter(z => z.zoneId === projection.zoneId && z.workspaceId === projection.workspaceId)
  const zone = zones?.[0]
  if (zones?.length !== 1 || zone?.hostId !== 'local' || !zone.directoryPath)
    throw new AgentMuxError('The mounted Zone needs a confirmed directory on its original Runtime.', 'SPACE_TARGET_MISMATCH')
  if (!sender.client.attestAgentCreation) unconfirmed()
  const { executorId } = input
  const inventory = parseHostExecutorInventory(await invoke({ method: 'listHostExecutors', args: [{ executorId, refresh: false }] }))
  const selected = inventory.executors.find(entry => entry.executorId === executorId)
  if (inventory.runtimeId !== runtimeId || inventory.executors.length !== 1 || !selected)
    throw new AgentMuxError('The original Runtime did not confirm this Agent Executor.', 'EXECUTOR_UNKNOWN')
  const agentSessionId = rpcString(await invoke({ method: 'resolveAgentCreationSessionId', args: [createOperationId] }), 'Original Session')
  const epoch = await invoke({ method: 'readAgentInputEpoch', args: [] })
  const intent: AgentMuxHostAgentCreateInput = { createOperationId, agentSessionId, workspacePath: zone.directoryPath,
    executorId, executorRevision: selected.configRevision, inputRuntimeId: runtimeId,
    ...(epoch === undefined ? {} : { inputEpoch: rpcString(epoch, 'Original input epoch') }),
    ...(input.prompt === undefined ? {} : { prompt: input.prompt }) }
  const admission = await sender.client.attestAgentCreation({
    caller: { agentSessionId: sender.agentSessionId, capability: sender.capability },
    target: { runtimeId, intentDigest: hostAgentCreationIntent(intent) }
  })
  if (admission.source.runtimeId !== source.runtimeId || admission.source.agentSessionId !== sender.agentSessionId ||
      admission.target.runtimeId !== runtimeId || admission.target.intentDigest !== hostAgentCreationIntent(intent)) unconfirmed()
  intent.initialMessageAdmission = admission
  signal?.throwIfAborted()
  const result = rpcRecord(await invoke({ method: 'createHostAgentWithDelivery', args: [intent] }))
  return receipt(result.session, intent, result.creation)
}

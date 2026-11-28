import { AgentMuxError } from './errors.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import type { AgentMuxSpawnCreator } from './agent-spawn.js'
import type { AgentMuxAgentSession, AgentMuxRunRef } from './types.js'

export type AgentMuxAgentDerivation = {
  kind: 'custom' | 'experience'
  operationId: string
  agentSessionId: string
  owner: AgentMuxSpawnCreator['owner']
  run: AgentMuxRunRef | null
}

export type AgentMuxAgentParent = Omit<AgentMuxAgentDerivation, 'kind' | 'operationId'> & {
  kind: AgentMuxAgentDerivation['kind'] | 'fork' | 'takeover' | 'spawn'
  createOperationId: string
}

export function parseAgentCreationParent(value: unknown): AgentMuxAgentParent {
  const record = rpcRecord(value, ['kind', 'createOperationId', 'agentSessionId', 'owner', 'run'])
  const kind = record.kind
  if (kind !== 'spawn' && kind !== 'fork' && kind !== 'takeover' && kind !== 'custom' && kind !== 'experience') {
    throw new AgentMuxError('Invalid original Agent parent kind.', 'CONTROL_PROTOCOL_ERROR')
  }
  const { operationId, agentSessionId, owner, run } = parseAgentDerivation({
    kind: 'custom', operationId: record.createOperationId, agentSessionId: record.agentSessionId, owner: record.owner, run: record.run
  })
  return { kind, createOperationId: operationId, agentSessionId, owner, run }
}

export function parseAgentDerivation(value: unknown): AgentMuxAgentDerivation {
  const record = rpcRecord(value, ['kind', 'operationId', 'agentSessionId', 'owner', 'run'])
  if (record.kind !== 'custom' && record.kind !== 'experience') throw new AgentMuxError('Invalid original Agent derivation kind.', 'INVALID_AGENT_DERIVATION')
  const owner = rpcRecord(record.owner, ['kind', 'runtimeId'])
  const kind = owner.kind
  if (kind !== 'local' && kind !== 'runtime' || kind === 'local' && Object.hasOwn(owner, 'runtimeId')) {
    throw new AgentMuxError('The original parent owner is invalid.', 'INVALID_AGENT_DERIVATION')
  }
  return { kind: record.kind, operationId: rpcString(record.operationId, 'Derivation operation'),
    agentSessionId: rpcString(record.agentSessionId, 'Source Agent Session'),
    owner: kind === 'local' ? { kind } : { kind, runtimeId: rpcString(owner.runtimeId, 'Source Runtime') },
    run: record.run === null ? null : { runId: rpcString(rpcRecord(record.run, ['runId']).runId, 'Source Agent Run') } }
}

/** The direct parent is a view of an existing creation, independent of input author and authority. */
export function agentCreationParent(session: Pick<AgentMuxAgentSession, 'agentSessionId' | 'creation' | 'forkedFrom'>,
  executionRuntimeId = session.creation?.takeover?.destination.owner.runtimeId): AgentMuxAgentParent | null {
  const { creation, forkedFrom } = session
  if (!creation || creation.persistence === 'unconfirmed') return null
  const createOperationId = creation.createOperationId
  if (forkedFrom) return forkedFrom.agentSessionId === session.agentSessionId ? null : {
    kind: 'fork', createOperationId, agentSessionId: forkedFrom.agentSessionId, run: forkedFrom.expectedRun, owner: { kind: 'local' }
  }
  const takeover = creation.takeover?.source
  if (takeover?.agentSessionId) return {
    kind: 'takeover', createOperationId, agentSessionId: takeover.agentSessionId, run: takeover.run,
    owner: takeover.runtimeId === executionRuntimeId ? { kind: 'local' } : { kind: 'runtime', runtimeId: takeover.runtimeId }
  }
  if (creation.derivation) {
    const { kind, agentSessionId, owner, run } = creation.derivation
    return { kind, createOperationId, agentSessionId, owner, run }
  }
  return !creation.createdBy ? null : { kind: 'spawn', createOperationId, ...creation.createdBy }
}

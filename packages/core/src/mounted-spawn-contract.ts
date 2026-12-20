import { AgentMuxError } from './errors.js'
import { parseAgentSpawnCreator, type AgentMuxSpawnCreator } from './agent-spawn.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import type { AgentMuxAgentCreationFact } from './types.js'

export type MountedSpawnLookup = { regionId: string; expectedRuntimeId: string; operationId: string }
export type MountedSpawnInput = MountedSpawnLookup & { executorId: string; prompt?: string }
export type MountedSpawnReceipt = {
  operationId: string
  runtimeId: string
  createOperationId: string
  agentSessionId: string
  runId: string | null
  executorId: string | null
  executorRevision: string
  createdBy: AgentMuxSpawnCreator
  state: 'prepared' | 'closed' | 'retired' | 'unconfirmed' | 'created'
  initialPrompt: AgentMuxAgentCreationFact['initialPrompt']
}

export function mountedSpawnInput(value: unknown, inspect: boolean): MountedSpawnInput | MountedSpawnLookup {
  const p = rpcRecord(value, ['regionId', 'expectedRuntimeId', 'operationId', ...(inspect ? [] : ['executorId', 'prompt'])])
  const lookup = { regionId: rpcString(p.regionId, 'Mounted Region'), expectedRuntimeId: rpcString(p.expectedRuntimeId, 'Original Runtime'),
    operationId: rpcString(p.operationId, 'Original operation') }
  if (inspect) return lookup
  if (p.prompt !== undefined && (typeof p.prompt !== 'string' || !p.prompt.trim() || p.prompt.includes('\0')))
    throw new AgentMuxError('Initial prompt must contain text.', 'INVALID_CONTROL_REQUEST')
  return { ...lookup, executorId: rpcString(p.executorId, 'Executor'),
    ...(p.prompt === undefined ? {} : { prompt: p.prompt }) }
}

export function mountedSpawnReceipt(value: unknown, input: MountedSpawnInput | MountedSpawnLookup, callerId?: string): MountedSpawnReceipt {
  const p = rpcRecord(value, ['operationId','runtimeId','createOperationId','agentSessionId','runId','executorId','executorRevision','createdBy','state','initialPrompt'], 'CONTROL_PROTOCOL_ERROR')
  const by = parseAgentSpawnCreator(p.createdBy)
  if (by.owner.kind !== 'runtime' || by.owner.runtimeId === input.expectedRuntimeId || callerId && by.agentSessionId !== callerId ||
      p.runtimeId !== input.expectedRuntimeId || p.operationId !== input.operationId || 'executorId' in input && input.executorId !== p.executorId ||
      !['prepared','closed','retired','unconfirmed','created'].includes(String(p.state)) || typeof p.state !== 'string' ||
      !['not-requested','unknown','confirmed','unconfirmed'].includes(String(p.initialPrompt)) || typeof p.initialPrompt !== 'string' ||
      (p.state !== 'retired' || p.executorId !== null) && (typeof p.executorId !== 'string' || !p.executorId) ||
      [p.createOperationId,p.agentSessionId,p.executorRevision].some(v => typeof v !== 'string' || !v) ||
      (p.runId !== null || p.state === 'created') && (typeof p.runId !== 'string' || !p.runId))
    throw new AgentMuxError('The original mounted creation receipt is unconfirmed. Inspect the same operation.', 'CONTROL_PROTOCOL_ERROR')
  return p as MountedSpawnReceipt
}

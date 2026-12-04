import { optionalInputEpoch } from './agent-prompt-condition.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { parseScheduleTarget, parseScheduleRecord, parseProgressTaskSource, parseAutomationAgentScope } from './public-rpc-schedules.js'
import { continuousProgressRequestDigest, isAgentSchedule, sameContinuousProgressTarget, matchesAutomationTarget, parseGoalContinuationLoop, progressCreationMatches,
  type AutomationAgentScope, type ProgressCreationReceipt, type ContinuousProgressLoop, type ContinuousProgressTarget, type ContinuousProgressCreation } from './continuous-progress-scheduler.js'
import type { AgentMuxRpcCallContext } from './public-rpc-service.js'
export type AgentProgressParams = {
  'agent.progress.list': { target: ContinuousProgressTarget; operationId?: string }
  'agent.progress.create': ContinuousProgressCreation
  /** Action/update identity includes the exact target, loop and expected revision. A new basis is a new transaction. */
  'agent.progress.action': { target: ContinuousProgressTarget; loopId: string; action: 'pause' | 'resume' | 'stop' | 'check'; expectedLoop: ContinuousProgressLoop; operationId: string }
  'agent.progress.update': { target: ContinuousProgressTarget; loopId: string; expectedLoop: ContinuousProgressLoop; intervalMs: number; prompt: string; operationId: string }
}
export type AgentProgressMethod = keyof AgentProgressParams
type ProgressReceipt = { loop: ContinuousProgressLoop; diskDurability: 'confirmed'; agentScope?: AutomationAgentScope }
export type AgentProgressResults = { 'agent.progress.list': { loops: ContinuousProgressLoop[]; creationReceipt?: ProgressCreationReceipt; agentScope?: AutomationAgentScope };
  'agent.progress.create': ProgressReceipt | { creationReceipt: ProgressCreationReceipt; diskDurability: 'confirmed' }; 'agent.progress.action': ProgressReceipt; 'agent.progress.update': ProgressReceipt }
export type AgentProgressOwner = { call<M extends AgentProgressMethod>(method: M, input: AgentProgressParams[M], context: AgentMuxRpcCallContext): Promise<AgentProgressResults[M]> }
export const AGENT_PROGRESS_METHODS = { 'agent.progress.list': 'short', 'agent.progress.create': 'long', 'agent.progress.action': 'long', 'agent.progress.update': 'long' } as const
export const isAgentProgressMethod = (value: string): value is AgentProgressMethod => Object.hasOwn(AGENT_PROGRESS_METHODS, value)
const id = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && !/[\0\r\n]/u.test(v)
export function parseAgentProgressParams<M extends AgentProgressMethod>(method: M, input: unknown): AgentProgressParams[M] {
  const p = rpcRecord(input, method === 'agent.progress.list' ? ['target','operationId'] : method === 'agent.progress.create' ? ['inputEpoch','target','intervalMs','prompt','taskSource','operationId'] : method === 'agent.progress.update' ? ['target','loopId','expectedLoop','intervalMs','prompt','operationId'] : ['target','loopId','action','expectedLoop','operationId'])
  if(method==='agent.progress.create')optionalInputEpoch(p.inputEpoch)
  parseScheduleTarget(p.target)
  if ((method !== 'agent.progress.list' || p.operationId !== undefined) && !id(p.operationId)) throw new AgentMuxError('Continuous progress requires its original operation identity.', 'INVALID_CONTROL_REQUEST')
  if (method === 'agent.progress.create' || method === 'agent.progress.update') {
    if (!Number.isSafeInteger(p.intervalMs) || (p.intervalMs as number) < 60_000 || typeof p.prompt !== 'string' || !p.prompt.trim() || method === 'agent.progress.update' && (p.prompt.length > 64 * 1024 || p.prompt.includes('\0'))) throw new AgentMuxError('Continuous progress requires an explicit interval and original prompt.', 'INVALID_CONTROL_REQUEST')
    if (p.taskSource !== undefined) parseProgressTaskSource(p.taskSource)
  }
  if (method === 'agent.progress.action' && (!id(p.loopId) || !['pause','resume','stop','check'].includes(String(p.action)))) throw new AgentMuxError('Continuous progress action requires its original loop, saved execution intent and action.', 'INVALID_CONTROL_REQUEST')
  if (method === 'agent.progress.action' || method === 'agent.progress.update') {
    if (!id(p.loopId)) throw new AgentMuxError('Continuous progress requires its original loop.', 'INVALID_CONTROL_REQUEST')
    parseScheduleRecord(p.expectedLoop)
  }
  return p as AgentProgressParams[M]
}
export function parseAgentProgressResult<M extends AgentProgressMethod>(method: M, result: unknown, input: AgentProgressParams[M]): AgentProgressResults[M] {
  const p = rpcRecord(result, method === 'agent.progress.list' ? ['loops', 'agentScope', 'creationReceipt']
    : method === 'agent.progress.create' ? ['loop', 'diskDurability', 'agentScope', 'creationReceipt']
    : ['loop','diskDurability','agentScope'], 'CONTROL_PROTOCOL_ERROR')
  const scope = p.agentScope === undefined ? undefined : parseAutomationAgentScope(p.agentScope, input.target)
  if (method === 'agent.progress.list' && !Array.isArray(p.loops) || method !== 'agent.progress.list' && p.diskDurability !== 'confirmed') throw new AgentMuxError('Continuous progress observation is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
  if (p.creationReceipt !== undefined) {
    const code = 'CONTROL_PROTOCOL_ERROR'
    const receipt = rpcRecord(p.creationReceipt, ['target', 'operationId', 'requestDigest'], code)
    if (!sameContinuousProgressTarget(parseScheduleTarget(receipt.target, code), input.target) ||
      !id(receipt.operationId) || receipt.operationId !== input.operationId ||
      typeof receipt.requestDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(receipt.requestDigest))
      throw new AgentMuxError('Continuous progress returned another creation receipt.', code)
    if (method === 'agent.progress.create') {
      if (p.loop !== undefined || scope || !progressCreationMatches(receipt as ProgressCreationReceipt, input as ContinuousProgressCreation))
        throw new AgentMuxError('Continuous progress returned another original creation.', code)
      return p as AgentProgressResults[M]
    }
  }
  const loops = method === 'agent.progress.list' ? p.loops as unknown[] : [p.loop]
  for (const value of loops) {
    const goal = method === 'agent.progress.list' && (value as ContinuousProgressLoop | null)?.taskSource?.kind === 'goal'
    const loop = goal ? parseGoalContinuationLoop(value) : parseScheduleRecord(value)
    if (isAgentSchedule(loop) || !goal && loop.taskSource?.kind === 'goal' ||
      !(method === 'agent.progress.create' ? sameContinuousProgressTarget(loop, input.target) : matchesAutomationTarget(loop, input.target, goal ? undefined : scope)))
      throw new AgentMuxError('Continuous progress returned another exact target.', 'CONTROL_PROTOCOL_ERROR')
    if (method === 'agent.progress.list' && input.operationId !== undefined && loop.creationOperationId !== input.operationId && loop.lastMutation?.operationId !== input.operationId) throw new AgentMuxError('Continuous progress returned another original operation.', 'CONTROL_PROTOCOL_ERROR')
    if (method === 'agent.progress.create' && !progressCreationMatches(loop, input as AgentProgressParams['agent.progress.create'])) throw new AgentMuxError('Continuous progress returned another original creation.', 'CONTROL_PROTOCOL_ERROR')
    if (method === 'agent.progress.action') {
      const request = input as AgentProgressParams['agent.progress.action'], receipt = loop.lastMutation
      if (loop.loopId !== request.loopId || !receipt || receipt.operationId !== request.operationId || receipt.action !== request.action ||
        receipt.expectedRevision !== (request.expectedLoop.revision ?? 0) || receipt.requestDigest !== continuousProgressRequestDigest(request)) throw new AgentMuxError('Continuous progress returned another original action.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (method === 'agent.progress.update') {
      const request = input as AgentProgressParams['agent.progress.update']
      if (loop.loopId !== request.loopId || loop.intervalMs !== request.intervalMs || loop.prompt !== request.prompt || loop.lastMutation?.action !== 'update' || loop.lastMutation.operationId !== request.operationId || loop.lastMutation.expectedRevision !== (request.expectedLoop.revision ?? 0) || loop.lastMutation.requestDigest !== continuousProgressRequestDigest(request) || loop.revision !== (request.expectedLoop.revision ?? 0) + 1) throw new AgentMuxError('Continuous progress returned another original update.', 'CONTROL_PROTOCOL_ERROR')
    }
  }
  return p as AgentProgressResults[M]
}

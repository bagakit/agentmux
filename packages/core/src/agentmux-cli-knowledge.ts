import { manageKnowledgeMemory, type MemoryRequest } from './knowledge-memory.js'
import { reviewKnowledgeMemory, type MemoryReview } from './knowledge-memory-bench.js'
import { correctKnowledge, type KnowledgeCorrection } from './knowledge-correction.js'
import type { AgentMuxRpcClient } from './public-rpc-client.js'

type KnowledgeMethod = 'knowledge.memory' | 'knowledge.dream' | 'knowledge.correct'

export function isKnowledgeCliMethod(method: string): method is KnowledgeMethod {
  return method === 'knowledge.memory' || method === 'knowledge.dream' || method === 'knowledge.correct'
}

/** The CLI composes these operations over Files. A pending ticket acknowledges only begin. */
export async function runKnowledgeCli(client: Pick<AgentMuxRpcClient, 'call'>, operation: KnowledgeMethod, params: Record<string, unknown>) {
  if (operation === 'knowledge.correct') {
    const result = await correctKnowledge(client, params as KnowledgeCorrection)
    return { ok: result.status === 'verified' || result.status === 'current', operation, result }
  }
  const result = operation === 'knowledge.memory' ? await manageKnowledgeMemory(client, params as MemoryRequest)
    : await reviewKnowledgeMemory(client, params as MemoryReview)
  const ok = ['current', 'withdrawn', 'candidate', 'unchanged'].includes(result.status) ||
    (result.status === 'pending' && params.action === 'begin')
  return { ok, operation, result }
}

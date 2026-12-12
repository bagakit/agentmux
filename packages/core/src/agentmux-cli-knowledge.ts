import { readSiteNote, writeSiteNote, type SiteNoteWrite } from './knowledge-site.js'
import { manageKnowledgeMemory, type MemoryRequest } from './knowledge-memory.js'
import { reviewKnowledgeMemory, type MemoryReview } from './knowledge-memory-bench.js'
import { correctKnowledge, type KnowledgeCorrection } from './knowledge-correction.js'
import type { AgentMuxRpcClient } from './public-rpc-client.js'

type KnowledgeMethod = 'knowledge.memory' | 'knowledge.dream' | 'knowledge.correct' | 'knowledge.site.read' | 'knowledge.site.write'

export function isKnowledgeCliMethod(method: string): method is KnowledgeMethod {
  return method === 'knowledge.memory' || method === 'knowledge.dream' || method === 'knowledge.correct' || method === 'knowledge.site.read' || method === 'knowledge.site.write'
}

/** The CLI composes these operations over the original public owners. A pending ticket acknowledges only begin. */
export async function runKnowledgeCli(client: Pick<AgentMuxRpcClient, 'call'>, operation: KnowledgeMethod, params: Record<string, unknown>) {
  if (operation === 'knowledge.site.read') return { ok: true, operation, result: await readSiteNote(client, params.hostname as string) }
  if (operation === 'knowledge.site.write') return { ok: true, operation, result: await writeSiteNote(client, params as SiteNoteWrite) }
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

import type { AgentSessionHistoryItem, AgentSessionHistoryReadPage } from '@agentmux/core'

export type AgentTurnThroughput = { outputTokens: number; durationMs: number; completedAt: number | null; tokensPerSecond: number }

/** Native history pages are chronological. Cumulative usage snapshots are never summed. */
export function agentTurnThroughput(page: AgentSessionHistoryReadPage): AgentTurnThroughput | null {
  if (page.source !== 'native' || page.order !== 'chronological-page') return null
  let completion: AgentSessionHistoryItem | undefined
  for (let i = page.items.length - 1; i >= 0; i--) {
    const entry = page.items[i]!
    if (entry.kind !== 'item') break
    const item = entry.item as AgentSessionHistoryItem
    if (!completion && item.turnOutcome?.status === 'completed') {
      completion = item
      if (!item.turnId || item.metricsDiagnostic || item.metrics?.scope !== 'turn' || !item.metrics.durationMs) break
    }
    if (!completion || item.turnId !== completion.turnId || item.metrics?.scope !== 'turn') continue
    if (item.metricsDiagnostic) break
    const outputTokens = item.metrics.usage?.outputTokens
    if (outputTokens === undefined) continue
    const durationMs = completion.metrics!.durationMs!
    const tokensPerSecond = outputTokens / (durationMs / 1000)
    if (!Number.isFinite(tokensPerSecond)) break
    return { outputTokens, durationMs, completedAt: completion.completedAt ?? completion.startedAt ?? null, tokensPerSecond }
  }
  return null
}

import { outputProviders } from '@agentmux/providers/machine-output'
import type { AgentProviderSessionHistoryContext, AgentProviderSessionHistoryPage } from './types.js'
import type { AgentModelUsage } from './model-usage.js'
import { NativeJsonlHistoryReader } from './native-jsonl-history-reader.js'
import { OUTPUT_WINDOW_MS } from './output-throughput.js'
import { SESSION_HISTORY_MAX_PAGE_BYTES } from './session-history.js'

export const MAX_USAGE_SCAN_BYTES = 32 * 1024 * 1024

/** Busy conversations can fill a page with tools in seconds. Keep the exact
 * page cut and use only earlier response receipts, never sparse tool timing. */
export async function earlierUsageResponses(context: AgentProviderSessionHistoryContext, page: AgentProviderSessionHistoryPage) {
  const earlier: AgentModelUsage['responses'] = []
  if (!page.nextCursor || !context.transcriptPath) return earlier
  const provider = outputProviders.find(p => p.id === context.source.providerId)
  if (!provider) return earlier
  const since = Date.now() - OUTPUT_WINDOW_MS
  const seen = new Set<string>()
  for (const item of page.items) {
    const response = item.metrics?.response
    if (!response) continue
    if (item.startedAt !== undefined && item.startedAt <= since) return earlier
    seen.add(response.id)
  }
  if (seen.size >= context.limit) return earlier
  try {
    const reader = await NativeJsonlHistoryReader.open({ ...context, cursor: page.nextCursor },
      { startedAt: Date.now(), bytesRead: 0, maxBytes: MAX_USAGE_SCAN_BYTES + SESSION_HISTORY_MAX_PAGE_BYTES })
    try {
      const source = await provider.open(context.transcriptPath, () => reader.readFirst(), context.source.nativeSessionId)
      if (!source) return earlier
      let gap = false
      for await (const record of reader.recentBefore(provider.markers, MAX_USAGE_SCAN_BYTES)) {
        const fact = record && source.project(record)
        if (fact === null) { gap = true; continue }
        if (!fact?.responseId || seen.has(fact.responseId)) continue
        // A receipt outside the window certifies complete coverage to Fleet.
        // Never supply that witness across a damaged or unqualified record.
        if (gap && fact.at <= since) break
        const { responseId, timingKey, ...receipt } = fact
        const generationMs = timingKey && receipt.outputTokens > 1 ? context.decodeTiming?.(timingKey) : undefined
        earlier.push({ ...receipt, ...(generationMs !== undefined && { generationMs }) })
        seen.add(responseId)
        if (receipt.at <= since || seen.size >= context.limit) break
      }
      await reader.verifyUnchanged()
    } finally { await reader.close() }
  } catch {
    context.signal.throwIfAborted()
    // A stale cursor or unavailable extension cannot revoke the verified tail.
    return []
  }
  return earlier
}

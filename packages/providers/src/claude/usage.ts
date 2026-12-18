import { isTokenCount, responseCounts, type OutputRecord } from '../output-source.js'

export const CLAUDE_USAGE_CAPABILITY = { kind: 'native-transcript', transcriptFormat: 'claude-jsonl' } as const

export function isClaudeGeneratedRecord(record: OutputRecord) {
  return record.isCompactSummary === true || record.isSynthetic === true || record.isMeta === true || record.isApiErrorMessage === true
}

/** Fresh, read and created tokens are disjoint. The creation breakdown repeats the created tokens. */
export function claudeResponseUsage(usage: OutputRecord | undefined) {
  if (!usage) return
  const { input_tokens: fresh, cache_read_input_tokens: read, cache_creation_input_tokens: created } = usage
  const input = isTokenCount(fresh) && isTokenCount(read) && isTokenCount(created) ? fresh + read + created : undefined
  return responseCounts(usage.output_tokens, input, read)
}

/** Claude's assistant message owns response accounting; cache fields are not added twice. */
export function projectClaudeUsage(record: unknown, observedAt: number) {
  if (!record || typeof record !== 'object') return null
  const message = (record as { message?: unknown }).message
  if (!message || typeof message !== 'object') return null
  const usage = (message as { usage?: unknown }).usage
  if (!usage || typeof usage !== 'object') return null
  const { input_tokens: input, output_tokens: output } = usage as Record<string, unknown>
  if (typeof input !== 'number' || typeof output !== 'number') return null
  return { scope: 'response', inputTokens: input, outputTokens: output, totalTokens: input + output, observedAt }
}

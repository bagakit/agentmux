export type OutputRecord = Record<string, unknown>
export type ResponseCounts = { outputTokens: number; inputTokens?: number; cachedInputTokens?: number }
type OutputFact = ResponseCounts & { at: number; responseId?: string }
/** undefined is unrelated or inherited, null is a usage claim without sufficient evidence. */
export type OutputSource = {
  id: string
  project(record: OutputRecord): OutputFact | null | undefined
}
export type OutputProvider = {
  id: string
  roots(env: Readonly<NodeJS.ProcessEnv>): string[]
  accepts(name: string): boolean
  /** Optional native activity hints. They never establish file identity or usage. */
  recentPaths?(root: string, since: number, limit: number): Promise<string[]>
  /** Necessary ASCII tokens for candidate selection only. The projector verifies the actual record. */
  markers: readonly string[]
  open(path: string, first: () => Promise<OutputRecord | null>): Promise<OutputSource | undefined>
}

export const isTokenCount = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0

/** Only cache reads paired with a known, inclusive input count can establish a hit rate. */
export function responseCounts(output: unknown, input: unknown, cached: unknown): ResponseCounts | undefined {
  if (!isTokenCount(output)) return
  const counts: ResponseCounts = { outputTokens: output }
  if (isTokenCount(input)) {
    counts.inputTokens = input
    if (isTokenCount(cached) && cached <= input) counts.cachedInputTokens = cached
  }
  return counts
}

export function outputFact(row: OutputRecord, counts: ResponseCounts | undefined, responseId?: unknown): OutputFact | null {
  const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
  if (!Number.isSafeInteger(at) || at < 0 || !counts) return null
  if (responseId === undefined) return { at, ...counts }
  return typeof responseId === 'string' && responseId.trim() && responseId.length <= 512
    ? { at, ...counts, responseId } : null
}

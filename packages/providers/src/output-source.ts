export type OutputRecord = Record<string, unknown>
export type ResponseCounts = { outputTokens: number; inputTokens?: number; cachedInputTokens?: number }
type OutputFact = ResponseCounts & { at: number; responseId?: string; model?: string; timingKey?: string }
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
  /** A pinned history can be a renamed copy. Only discovery uses file layout to infer ownership. */
  open(path: string, first: () => Promise<OutputRecord | null>, nativeSessionId?: string): Promise<OutputSource | undefined>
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

const label = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 512 && !!value.trim() && !/[\u0000-\u001f\u007f]/u.test(value)

export function outputFact(row: OutputRecord, counts: ResponseCounts | undefined,
  response?: { id: unknown; model: unknown; timingKey?: string | undefined }): OutputFact | null {
  const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
  if (!Number.isSafeInteger(at) || at < 0 || !counts) return null
  if (!response) return { at, ...counts }
  const { id, model, timingKey } = response
  if (!label(id)) return null
  return { at, ...counts, responseId: id, ...(label(model) && { model }), ...(timingKey && { timingKey }) }
}

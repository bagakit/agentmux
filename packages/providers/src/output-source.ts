export type OutputRecord = Record<string, unknown>
/** undefined is unrelated or inherited, null is a usage claim without sufficient evidence. */
export type OutputSource = {
  id: string
  project(record: OutputRecord): { at: number; outputTokens: number; responseId?: string } | null | undefined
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

export function outputFact(row: OutputRecord, output: unknown, responseId?: unknown) {
  const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
  if (!Number.isSafeInteger(at) || at < 0 || typeof output !== 'number' || !Number.isSafeInteger(output) || output < 0) return null
  if (responseId === undefined) return { at, outputTokens: output }
  return typeof responseId === 'string' && responseId.trim() && responseId.length <= 512
    ? { at, outputTokens: output, responseId } : null
}

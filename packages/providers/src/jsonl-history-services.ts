import type { NativeProviderError } from './provider-error.js'

/* Native protocol readers project records through the original Core's JSONL source and materializer. */
export type NativeHistoryTarget = { source: { providerId: string; nativeSessionId: string }; signal: AbortSignal }
export type NativeHistoryReadBudget = { bytesRead: number; startedAt: number; maxBytes?: number }
/** A Provider may project declared arrays only after it has qualified the complete record. */
export type NativeHistoryArrayProjection = {
  parentKey: string
  fields: ReadonlySet<string>
  accepts(record: Record<string, unknown>): boolean
}
export type NativeHistoryText<Text> = string | Text

export type NativeHistoryPart<Text> = (
  | { kind: 'text'; text: NativeHistoryText<Text>; readingRange?: { start: number; end: number } }
  | { kind: 'resource'; resourceType: 'image' | 'audio' | 'file' | 'other' | 'text'; reference: NativeHistoryText<Text>; label?: string }
  | { kind: 'reasoning'; text: NativeHistoryText<Text>; signature?: NativeHistoryText<Text>; redacted?: boolean }
  | { kind: 'tool-call'; name: string; input: NativeHistoryText<Text>; callId?: string }
  | { kind: 'tool-result'; output: NativeHistoryText<Text>; name?: string; callId?: string; failed?: boolean }
) & {
  contentEligibility?: 'public' | 'private' | 'unconfirmed'
  contentRole?: 'tool' | 'reasoning'
}

export type NativeHistoryItem<Text> = {
  id: string
  turnId?: string
  kind: 'user-message' | 'assistant-message' | 'system-message' | 'activity'
  recordPurpose?: 'system-event'
  messagePhase?: 'progress' | 'final'
  backgroundTask?: { taskId: string; nativeTaskRunId?: string; nativeToolCallId: string; status: 'completed' | 'failed' | 'stopped' }
  followUpPrompts?: string[]
  questionAnswers?: Array<{ questionId: string; answer: string; prompt?: string }>
  contentParts: NativeHistoryPart<Text>[]
  title?: string
  startedAt?: number
  completedAt?: number
}

export type NativeHistoryReaderContext<Context> = Omit<Context, 'cursor' | 'transcriptPath' | 'limit'> & {
  cursor?: string
  transcriptPath?: string
  limit: number
}

export type NativeJsonlHistoryReader<Text, Item> = {
  readonly continuation: string | undefined
  readFirst(): Promise<Record<string, unknown> | null>
  readPrevious(correlation?: string): Promise<{ value: Record<string, unknown>; start: number; end: number } | null>
  repeatPrevious(): void
  acceptHistoryItem(item: Item, cursors?: { changesCursor: string; replayCursor: string }): boolean
  verifyUnchanged(): Promise<void>
  nextCursor(continuation?: string): Promise<string | null>
  close(): Promise<void>
  materializeItem(item: NativeHistoryItem<Text>): Promise<Item>
}

export type NativeJsonlHistoryServices<Text, Context, Item> = {
  AgentMuxError: NativeProviderError
  NativeJsonlHistoryReader: { open(context: NativeHistoryReaderContext<Context>, budget?: NativeHistoryReadBudget): Promise<NativeJsonlHistoryReader<Text, Item>> }
  isNativeText(value: unknown): value is NativeHistoryText<Text>
  nativeJsonStringify(value: unknown, replacer?: null, space?: number): NativeHistoryText<Text>
  nativeTextConcat(...values: NativeHistoryText<Text>[]): NativeHistoryText<Text>
}

/** Two candidate records suffice to distinguish a unique occurrence from ambiguity. */
export async function readNativeInputCandidates<Row extends { value: Record<string, unknown>; start: number; end: number }, Item>(
  reader: { readPrevious(correlation?: string): Promise<Row | null>; verifyUnchanged(): Promise<void>; close(): Promise<void> },
  correlation: string, candidate: (row: Row) => Promise<Item | null>,
): Promise<Item[]> {
  try {
    const matches: Item[] = []
    while (matches.length < 2) {
      const row = await reader.readPrevious(correlation)
      if (!row) break
      const match = await candidate(row)
      if (match) matches.push(match)
    }
    await reader.verifyUnchanged()
    return matches
  } finally { await reader.close() }
}

export type RolloutUsage = {
  nativeSessionId: string
  usage: { sessionId: string; firstOrdinal: number | undefined } | undefined
}

const ordinal = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0

export function usageScope(header: Record<string, unknown>): RolloutUsage['usage'] {
  const sessionId = header.session_id === undefined ? header.id : header.session_id
  const firstOrdinal = header.subagent_history_start_ordinal
  if (typeof sessionId !== 'string' || !sessionId.trim() ||
    (firstOrdinal !== undefined && !ordinal(firstOrdinal))) return
  return { sessionId, firstOrdinal }
}

export function usageOrigin(record: Record<string, unknown>, payload: Record<string, unknown>, rollout: RolloutUsage) {
  const { nativeSessionId, usage: scope } = rollout
  if (!scope) return 'unconfirmed'
  const { sessionId, firstOrdinal } = scope
  // A child can inherit records already stamped with its own thread/session pair.
  // Its first ordinal is inclusive. Never substitute a file offset or a page index.
  if (firstOrdinal !== undefined || record.ordinal !== undefined) {
    if (!ordinal(record.ordinal)) return 'unconfirmed'
    if (firstOrdinal !== undefined && record.ordinal < firstOrdinal) return 'inherited'
  }
  // SessionMeta.id is a ThreadId. A spawned thread may share SessionMeta.session_id
  // with its parent, so neither identifier alone can qualify a split-ID counter.
  const counter = record.type === 'token_usage_record'
  if ((payload.thread_id !== undefined && payload.thread_id !== nativeSessionId) ||
    (payload.session_id !== undefined && payload.session_id !== sessionId) ||
    (counter && sessionId !== nativeSessionId && (payload.thread_id === undefined || payload.session_id === undefined))) {
    return 'unconfirmed'
  }
  return 'own'
}

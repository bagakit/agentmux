import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { codexTurnOutcome, codexTurnRecordId } from './turn-outcome.js'
import type { codexFailure } from './errors.js'

export type CodexPromptEvidence = {
  sourceId: string
  id: string
  state: 'idle' | 'working' | 'ended'
  nativeTurnId?: string
  turnModelId?: string
  nativeRecordId?: string
  nativeOrdinal?: number
  recordOffset?: number
  endReason?: 'interrupted' | 'completed' | 'failed'
  observedAt?: number
  failure?: ReturnType<typeof codexFailure>
}

export type CodexEvidenceContext = {
  nativeHandle?: Readonly<{ kind: string; providerId?: string; sessionId: string; transcriptPath?: string }>
  requireCompleteNativeSnapshot?: true
  nativePromptPredecessor?: Readonly<{ run: { runId: string }; sourceId: string; evidenceId: string }>
}

const TAIL_BYTES = 512 * 1024
const HEADER_BYTES = 512 * 1024
export const codexNativeSourceId = (sessionId: string, source: { dev: bigint; ino: bigint }): string =>
  createHash('sha256').update(`[${JSON.stringify(sessionId)},${source.dev},${source.ino}]`).digest('base64url')

type CodexTurnRecord = { timestamp?: unknown; type?: unknown; ordinal?: unknown; payload?: {
  type?: unknown; model?: unknown; turn_id?: unknown; thread_id?: unknown; completed_at_ms?: unknown
  event_id?: unknown; kind?: unknown; agent_thread_id?: unknown
  item?: { type?: unknown; id?: unknown; kind?: unknown; agent_thread_id?: unknown
    sender_thread_id?: unknown; receiver_thread_ids?: unknown; agents_states?: unknown; tool?: unknown; status?: unknown }
} }

function isSubagentActivity(record: CodexTurnRecord): boolean {
  return record?.type === 'event_msg' && record.payload?.type === 'item_completed' && record.payload.item?.type === 'SubAgentActivity'
}

function childId(id: unknown, parent: string): id is string {
  return typeof id === 'string' && !!id.trim() && id !== parent
}

export type CodexChildStatus = 'working' | 'completed' | 'failed' | 'interrupted'
type ChildVisitor = (id: string, status?: CodexChildStatus, observedAt?: number) => void

// A wait can report failure for the group while returning valid outcomes for
// individual children. Only parse exact native AgentStatus variants.
function outcomeOf(state: unknown): CodexChildStatus | undefined {
  if (state === 'interrupted') return 'interrupted'
  if (!state || typeof state !== 'object' || Object.keys(state).length !== 1) return
  if (Object.hasOwn(state, 'completed')) {
    const result = (state as { completed: unknown }).completed
    if (typeof result === 'string' || result === null) return 'completed'
  }
  if (Object.hasOwn(state, 'errored') && typeof (state as { errored: unknown }).errored === 'string') return 'failed'
}

/** Untimed legacy activity fences an older result but cannot refresh it. */
export function visitCodexChildActivity(value: unknown, parent: string, visit: ChildVisitor): void {
  const record = value as CodexTurnRecord, event = record?.payload
  if (record?.type !== 'event_msg' || !event) return
  if (event.type === 'sub_agent_activity') {
    if ((event.thread_id === undefined || event.thread_id === parent) && childId(event.agent_thread_id, parent) &&
      typeof event.event_id === 'string' && event.event_id.trim() && typeof event.kind === 'string' &&
      ['started', 'interacted', 'interrupted'].includes(event.kind)) visit(event.agent_thread_id)
    return
  }
  const item = event.item, at = event.completed_at_ms
  if (event.type !== 'item_completed' || event.thread_id !== parent ||
    typeof event.turn_id !== 'string' || !event.turn_id.trim() || typeof item?.id !== 'string' || !item.id.trim() ||
    typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0 ||
    record.ordinal !== undefined && !Number.isSafeInteger(record.ordinal)) return
  if (item.type === 'SubAgentActivity') {
    if (!childId(item.agent_thread_id, parent)) return
    const kind = item.kind
    if (kind === 'completed' || kind === 'interrupted') visit(item.agent_thread_id, kind, at)
    else if (kind === 'interacted' || kind === 'started') visit(item.agent_thread_id, 'working', at)
    return
  }
  const ids = item.receiver_thread_ids, states = item.agents_states
  if (item.type !== 'CollabAgentToolCall' || item.sender_thread_id !== parent ||
    (item.status !== 'completed' && !(item.tool === 'wait' && item.status === 'failed')) ||
    !Array.isArray(ids) || !ids.length || !states || typeof states !== 'object' || Array.isArray(states)) return
  const outcome = item.tool === 'wait' || item.tool === 'close_agent'
  if (!outcome && item.tool !== 'send_input' && item.tool !== 'spawn_agent' && item.tool !== 'resume_agent') return
  if (item.tool !== 'wait' && ids.length !== 1) return
  for (const id of ids) {
    if (!childId(id, parent) || !Object.hasOwn(states, id)) continue
    const state = (states as Record<string, unknown>)[id]
    const status = outcome ? outcomeOf(state) : state === 'running' ? 'working' : undefined
    if (status) visit(id, status, at)
  }
}

/** Undefined ignores an unrelated/older record; null means a malformed native turn fact. */
export function codexTurnRecordEvidence(value: unknown, sourceId: string, nativeSessionId: string,
  recordOffset: number, previous: CodexPromptEvidence | null = null): CodexPromptEvidence | null | undefined {
  const item = value as CodexTurnRecord
  if (isSubagentActivity(item)) return undefined
  const event = item?.payload
  const boundary = item?.type === 'event_msg' && ['task_started', 'task_complete', 'turn_aborted'].includes(String(event?.type))
  const turnRecord = item?.type === 'turn_context' || (item?.type === 'event_msg' &&
    event?.type === 'item_completed' && event.thread_id === nativeSessionId)
  if ((!boundary && !turnRecord) || !event || (event.thread_id !== undefined && event.thread_id !== nativeSessionId)) return undefined
  if (typeof event.turn_id !== 'string' || !event.turn_id) return null
  const ordinal = item.ordinal
  if (ordinal !== undefined && (typeof ordinal !== 'number' || !Number.isSafeInteger(ordinal))) return null
  // Both readers walk one verified append-only file. Rollouts without ordinals
  // still have exact byte positions, including when a watch overlaps its initial snapshot.
  if (previous?.recordOffset !== undefined && recordOffset <= previous.recordOffset) return undefined
  if (ordinal !== undefined && previous?.nativeOrdinal !== undefined && ordinal <= previous.nativeOrdinal) return undefined
  const state = !boundary || event.type === 'task_started' ? 'working' : 'ended'
  if (previous?.nativeTurnId) {
    const sameTurn = event.turn_id === previous.nativeTurnId
    // Item activity refreshes an established turn; only a real start/context opens another.
    if (event.type === 'item_completed' && (!sameTurn || previous.state === 'ended')) return undefined
    if (state === 'ended' && !sameTurn || state === 'working' && sameTurn && previous.state === 'ended') return undefined
  }
  // Only the original turn context declares its model. Later items and the end
  // keep that observation for this turn, never for the next one.
  const model = item.type === 'turn_context' ? event.model
    : previous?.nativeTurnId === event.turn_id ? previous.turnModelId : undefined
  const outcome = codexTurnOutcome(item as Record<string, unknown>, nativeSessionId)
  const observedAt = typeof item.timestamp === 'string' ? Date.parse(item.timestamp) : NaN
  return { sourceId, id: createHash('sha256').update(JSON.stringify([sourceId, ordinal ?? ['byte', recordOffset], item.type, event.type, event.turn_id])).digest('base64url'),
    ...(typeof model === 'string' && model.trim() && !/[\0\r\n]/u.test(model) ? { turnModelId: model } : {}),
    nativeTurnId: event.turn_id, nativeRecordId: codexTurnRecordId(value, recordOffset), recordOffset, state,
    ...(ordinal === undefined ? {} : { nativeOrdinal: ordinal }),
    ...(Number.isSafeInteger(observedAt) && observedAt >= 0 ? { observedAt } : {}),
    ...(outcome ? { endReason: outcome.status, ...(outcome.status === 'failed' ? { failure: outcome.failure } : {}) } : {}) }
}

/** Missing recent evidence is distinct from an invalid or unverified observation. */
export async function readCodexTurnSnapshot(context: CodexEvidenceContext, observeRecord?: (record: unknown, offset: number) => void):
  Promise<CodexPromptEvidence | { state: 'no-recent-turn'; sourceId: string } | null> {
  const handle = context.nativeHandle
  if (handle?.kind !== 'provider' || handle.providerId !== 'codex' || !handle.transcriptPath || !isAbsolute(handle.transcriptPath)) return null
  const file = await open(handle.transcriptPath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile()) return null
    const size = Number(stat.size)
    if (!Number.isSafeInteger(size)) return null
    const header = Buffer.alloc(Math.min(size, HEADER_BYTES))
    await file.read(header, 0, header.length, 0)
    const headerEnd = header.indexOf(10)
    if (headerEnd < 0) return null
    const meta = JSON.parse(header.subarray(0, headerEnd).toString('utf8')) as { type?: unknown; payload?: { id?: unknown; session_id?: unknown } }
    if (meta.type !== 'session_meta' || (meta.payload?.session_id ?? meta.payload?.id) !== handle.sessionId) return null
    const sourceId = codexNativeSourceId(handle.sessionId, stat)
    const noRecentTurn = { state: 'no-recent-turn' as const, sourceId }
    const predecessor = context.nativePromptPredecessor
    // The retained source must be exactly the one Core observed before this Run
    // started. A replacement cannot inherit an initial-idle authorization.
    if (predecessor && predecessor.sourceId !== sourceId) return null
    const currentEvidence = (evidence: CodexPromptEvidence): CodexPromptEvidence =>
      predecessor?.evidenceId === evidence.id
        ? { sourceId, id: createHash('sha256').update(JSON.stringify([
          'resumed-native-initial', predecessor.run.runId, sourceId, predecessor.evidenceId
        ])).digest('base64url'), state: 'idle' }
        : evidence
    const start = Math.max(0, size - TAIL_BYTES)
    const tail = Buffer.alloc(size - start)
    await file.read(tail, 0, tail.length, start)
    const completeEnd = tail.lastIndexOf(10)
    if (context.requireCompleteNativeSnapshot) {
      if (completeEnd < 0 || completeEnd !== tail.length - 1) return null
      const current = await lstat(handle.transcriptPath, { bigint: true })
      if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino ||
          current.size !== stat.size || current.mtimeNs !== stat.mtimeNs || current.ctimeNs !== stat.ctimeNs) return null
    }
    if (completeEnd < 0) return start ? noRecentTurn : null
    const first = start ? tail.indexOf(10) + 1 : 0
    if (start && first >= completeEnd) return noRecentTurn
    const lines = tail.subarray(first, completeEnd).toString('utf8').split('\n')
    let latest: CodexPromptEvidence | null = null
    let recordOffset = start + first
    for (const line of lines) {
      const value = JSON.parse(line)
      observeRecord?.(value, recordOffset)
      const evidence = codexTurnRecordEvidence(value, sourceId, handle.sessionId, recordOffset, latest)
      // A malformed current boundary cannot resurrect a prior success.
      if (evidence === null) return null
      if (evidence) latest = evidence
      recordOffset += Buffer.byteLength(line) + 1
    }
    if (latest) return currentEvidence(latest)
    // A complete, small new transcript with no turn can prove initial idle. A
    // retained suffix cannot make the same assertion.
    return start === 0 ? currentEvidence({ sourceId, id: sourceId, state: 'idle' }) : noRecentTurn
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  } finally { await file.close() }
}

/** Native pending steers are not written here; the complete visible pane guards them. */
export async function readCodexPromptExecutionEvidence(context: CodexEvidenceContext, observeRecord?: (record: unknown, offset: number) => void): Promise<CodexPromptEvidence | null> {
  const snapshot = await readCodexTurnSnapshot(context, observeRecord)
  return snapshot?.state === 'no-recent-turn' ? null : snapshot
}

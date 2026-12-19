import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { codexNativeSourceId, codexTurnRecordEvidence, readCodexTurnSnapshot, visitCodexChildActivity, type CodexChildStatus, type CodexEvidenceContext, type CodexPromptEvidence } from './turn-evidence.js'
import type { NativeJsonlHistoryReader } from '../jsonl-history-services.js'
import type { NativeProviderError } from '../provider-error.js'

type CodexSessionStatus = {
  recordId: string
  nativeTurnId: string
  turnModelId?: string
  nativeRecordId?: string
  initialSnapshot?: true
  sequence?: number
  sourcePosition?: { sourceId: string; offset: number }
  state: 'working' | 'done' | 'error' | 'unknown'
  endReason?: NonNullable<CodexPromptEvidence['endReason']>
  nativeObservedAt?: number
  failure?: NonNullable<CodexPromptEvidence['failure']>
}
type StatusContext = CodexEvidenceContext & {
  args: readonly string[]
  workspacePath: string
  signal: AbortSignal
  onStatus(status: CodexSessionStatus): void
  unsettledSubagents?: readonly { nativeAgentId: string; hookReceiptId: string; observedAt: number }[]
  settledSubagents?: StatusContext['unsettledSubagents']
  childCheckpoint?: ChildCheckpoint
  onSubagentActivity?(batch: readonly ChildActivity[], checkpoint?: ChildCheckpoint): void
  onSubagentCompletion?(completion: SubagentCompletion): void
  onSubagentRecoveryUnavailable?(message: string): void
  onUnavailable(code: string, message: string): void
}
type SubagentCompletion = { nativeSessionId: string; nativeAgentId: string; observedAt: number; startReceiptId?: string }
type ChildCheckpoint = { sourceId: string; offset: number; ordinal?: number }
type ChildActivity = SubagentCompletion & { status: CodexChildStatus }

function publishChildren(context: StatusContext, batch: ChildActivity[], checkpoint?: ChildCheckpoint) {
  if (!batch.length && !checkpoint) return
  if (context.onSubagentActivity) context.onSubagentActivity(batch, checkpoint)
  else for (const { status, ...completion } of batch) {
    if (status === 'completed') context.onSubagentCompletion?.(completion)
  }
}

type RetainedStatusHistory = Pick<NativeJsonlHistoryReader<never, unknown>, 'readPrevious' | 'verifyUnchanged' | 'close'> & {
  readonly sourceIdentity: Readonly<{ dev: number; ino: number }>
}
type HistoryObservation = { kind: 'invalidated' } | { kind: 'unavailable'; code: string; message: string }

const READ_BYTES = 512 * 1024

function recordOrdinal(value: unknown): number | undefined {
  const ordinal = (value as { ordinal?: unknown } | null)?.ordinal
  return typeof ordinal === 'number' && Number.isSafeInteger(ordinal) ? ordinal : undefined
}

function status(evidence: CodexPromptEvidence | null, context: CodexEvidenceContext): CodexSessionStatus | null {
  if (!evidence?.nativeTurnId || evidence.state === 'idle' || context.nativePromptPredecessor?.evidenceId === evidence.id) return null
  return { recordId: evidence.id, nativeTurnId: evidence.nativeTurnId,
    ...(evidence.turnModelId ? { turnModelId: evidence.turnModelId } : {}),
    ...(evidence.nativeRecordId ? { nativeRecordId: evidence.nativeRecordId } : {}),
    ...(evidence.nativeOrdinal === undefined ? {} : { sequence: evidence.nativeOrdinal }),
    ...(evidence.recordOffset === undefined ? {} : { sourcePosition: { sourceId: evidence.sourceId, offset: evidence.recordOffset } }),
    state: evidence.state === 'working' ? 'working' : evidence.endReason === 'failed' ? 'error' : evidence.endReason === 'completed' ? 'done' : 'unknown',
    ...(evidence.endReason ? { endReason: evidence.endReason } : {}),
    ...(evidence.observedAt === undefined ? {} : { nativeObservedAt: evidence.observedAt }),
    ...(evidence.failure ? { failure: evidence.failure } : {}) }
}

export function createCodexSessionStatus({ AgentMuxError, observeNativeJsonlHistory, openNativeHistory }: {
  AgentMuxError: NativeProviderError
  observeNativeJsonlHistory(context: { source: { providerId: string; nativeSessionId: string }; transcriptPath: string;
    workspacePath: string; command: string; args: readonly string[]; env: Readonly<NodeJS.ProcessEnv>; signal: AbortSignal;
    onChange(observation: HistoryObservation): void }): Promise<{ dispose(): void }>
  openNativeHistory(context: { nativeSessionId: string; transcriptPath: string; workspacePath: string; signal: AbortSignal }): Promise<RetainedStatusHistory>
}) {
  async function recoverSubagents(
    historyContext: Parameters<typeof openNativeHistory>[0],
    source: { dev: bigint; ino: bigint },
    retainedBoundary: number,
    admitted: NonNullable<StatusContext['unsettledSubagents']>,
    cursor: ChildCheckpoint | undefined
  ) {
    const history = await openNativeHistory(historyContext)
    try {
      const identity = history.sourceIdentity
      if (BigInt(identity.dev) !== source.dev || BigInt(identity.ino) !== source.ino) {
        throw new AgentMuxError('The retained child history no longer identifies the original native source.', 'AGENT_NATIVE_STATUS_SOURCE_CHANGED')
      }
      await history.verifyUnchanged()
      const remaining = new Map(admitted.map(child => [child.nativeAgentId, child]))
      const newest = new Map<string, { ordinal?: number; activity: ChildActivity }>()
      let lastOrdinal = cursor?.ordinal
      let issue: string | undefined
      // Only the interval not yet committed with the roster is eligible.
      // No suffix, even an entire main turn, is proof against a replay.
      while (remaining.size) {
        const entry = await history.readPrevious().catch(error => {
          issue = error instanceof Error ? error.message : 'The retained native child history is incomplete.'
          return null
        })
        if (!entry || entry.end <= (cursor?.offset ?? 0)) break
        if (entry.end > retainedBoundary) continue
        const ordinal = recordOrdinal(entry.value)
        if (ordinal !== undefined) {
          if (cursor?.ordinal !== undefined && ordinal <= cursor.ordinal) continue
          lastOrdinal = Math.max(lastOrdinal ?? ordinal, ordinal)
        }
        visitCodexChildActivity(entry.value, historyContext.nativeSessionId, (nativeAgentId, status, observedAt) => {
          const child = remaining.get(nativeAgentId)
          if (!child) return
          if (!status || observedAt === undefined) {
            remaining.delete(nativeAgentId)
            return
          }
          const previous = newest.get(nativeAgentId)
          if (observedAt < child.observedAt || previous && observedAt <= previous.activity.observedAt &&
            (ordinal === undefined || previous.ordinal === undefined || ordinal <= previous.ordinal)) return
          newest.set(nativeAgentId, { ...(ordinal === undefined ? {} : { ordinal }), activity: {
            status, nativeSessionId: historyContext.nativeSessionId, nativeAgentId, observedAt, startReceiptId: child.hookReceiptId } })
        })
        if (entry.start <= (cursor?.offset ?? 0)) break
      }
      await history.verifyUnchanged()
      return { confirmed: Array.from(newest.values(), entry => entry.activity), issue, lastOrdinal }
    } finally { await history.close() }
  }

  /** One exact source watch and bounded incremental bytes, independent of other Sessions/PTY traffic. */
  return async function observeCodexSessionStatus(context: StatusContext): Promise<{ dispose(): void }> {
    const handle = context.nativeHandle
    if (handle?.kind !== 'provider' || handle.providerId !== 'codex' || !handle.transcriptPath || !isAbsolute(handle.transcriptPath)) {
      throw new AgentMuxError('The native status source has not been established.', 'AGENT_NATIVE_STATUS_UNAVAILABLE')
    }
    const file = await open(handle.transcriptPath, constants.O_RDONLY | constants.O_NOFOLLOW)
    let observer: { dispose(): void } | undefined
    let recovery: AbortController | undefined
    let disposed = false, reading = false, queued = false, offset = 0
    let carry: Buffer = Buffer.alloc(0)
    let latest: CodexPromptEvidence | null = null
    const decoder = new TextDecoder('utf8', { fatal: true })
    const dispose = (): void => {
      if (disposed) return
      disposed = true; observer?.dispose(); recovery?.abort(); context.signal.removeEventListener('abort', dispose)
      void file.close()
    }
    const unavailable = (error: unknown): void => {
      if (disposed) return
      context.onUnavailable(error instanceof AgentMuxError ? error.code : 'AGENT_NATIVE_STATUS_UNAVAILABLE',
        error instanceof Error ? error.message : 'Native status observation failed. Inspect the Session to retry.')
      dispose()
    }
    try {
      context.signal.throwIfAborted()
      const stat = await file.stat({ bigint: true })
      const sourceId = codexNativeSourceId(handle.sessionId, stat)
      const header = Buffer.alloc(Math.min(Number(stat.size), READ_BYTES))
      await file.read(header, 0, header.length, 0)
      const end = header.indexOf(10)
      if (!stat.isFile() || end < 0) throw new AgentMuxError('Native status source identity is unknown.', 'AGENT_NATIVE_STATUS_UNCONFIRMED')
      const meta = JSON.parse(header.subarray(0, end).toString('utf8')) as { type?: string; payload?: { session_id?: string; id?: string } }
      if (meta.type !== 'session_meta' || (meta.payload?.session_id ?? meta.payload?.id) !== handle.sessionId ||
        (context.nativePromptPredecessor && context.nativePromptPredecessor.sourceId !== sourceId)) {
        throw new AgentMuxError('Native status source does not match the original conversation.', 'AGENT_NATIVE_STATUS_SOURCE_CHANGED')
      }
      const emit = (evidence: CodexPromptEvidence | null, initialSnapshot = false): void => {
        if (disposed || context.signal.aborted) return
        const next = status(evidence, context)
        if (next) context.onStatus({ ...next, ...(initialSnapshot ? { initialSnapshot: true as const } : {}) })
      }
      // Keep the predecessor's ordering/terminal fence even when its display is suppressed.
      const { nativePromptPredecessor: _predecessor, ...sourceContext } = context
      const remaining = new Map([...(context.unsettledSubagents ?? []), ...(context.settledSubagents ?? [])]
        .map(child => [child.nativeAgentId, child]))
      // A forward read can contain a wait followed by a new interaction. Publish
      // only the latest receipt per child in this read, independently of the main turn.
      const observeChildren = !!(context.onSubagentActivity || context.onSubagentCompletion)
      const children = new Map<string, ChildActivity>()
      const cursor = context.childCheckpoint?.sourceId === sourceId && context.childCheckpoint.offset <= stat.size
        ? context.childCheckpoint : undefined
      const covered = cursor?.offset ?? 0
      const backfill = remaining.size > 0 && stat.size > BigInt(READ_BYTES) && Number(stat.size) - covered >= READ_BYTES
      let recovering = backfill, gapObserved = false
      const overlapping = new Map<string, number>()
      let childOrdinal = cursor?.ordinal
      const checkpoint = (through: number, ordinal = childOrdinal): ChildCheckpoint =>
        ({ sourceId, offset: through, ...(ordinal === undefined ? {} : { ordinal }) })
      const collect = (value: unknown, live: boolean) => {
        const ordinal = recordOrdinal(value)
        if (ordinal !== undefined && childOrdinal !== undefined && ordinal <= childOrdinal) return
        if (ordinal !== undefined) childOrdinal = ordinal
        visitCodexChildActivity(value, handle.sessionId, (nativeAgentId, status, observedAt) => {
          if (!live && backfill && remaining.has(nativeAgentId)) return
          const start = live ? undefined : remaining.get(nativeAgentId)
          if (live && recovering && remaining.has(nativeAgentId) && observedAt !== undefined)
            overlapping.set(nativeAgentId, Math.max(observedAt, overlapping.get(nativeAgentId) ?? 0))
          if (observedAt !== undefined && observedAt < (children.get(nativeAgentId)?.observedAt ?? 0)) return
          if (!status || observedAt === undefined) {
            children.delete(nativeAgentId)
            remaining.delete(nativeAgentId)
          } else children.set(nativeAgentId, { nativeSessionId: handle.sessionId, nativeAgentId, observedAt, status,
            ...(start ? { startReceiptId: start.hookReceiptId } : {}) })
        })
      }
      function flushChildren(through: number, saveEmpty = false) {
        if (!children.size && !saveEmpty) return
        publishChildren(context, [...children.values()], !recovering && !gapObserved && through > covered ? checkpoint(through) : undefined)
        children.clear()
      }
      const snapshot = await readCodexTurnSnapshot(sourceContext, observeChildren ? (value, position) => {
        if (position >= covered && position < stat.size) collect(value, false)
      } : undefined)
      if (!snapshot) throw new AgentMuxError('The current native turn status is unknown. No completion was inferred.', 'AGENT_NATIVE_STATUS_UNCONFIRMED')
      if (snapshot.sourceId !== sourceId) throw new AgentMuxError('Native status source changed during the read.', 'AGENT_NATIVE_STATUS_SOURCE_CHANGED')
      const initial = snapshot.state === 'no-recent-turn' ? null : snapshot
      latest = initial
      offset = Number(stat.size)
      // Do not join an incomplete pre-watch suffix to an unrelated subsequent line.
      const lastByte = Buffer.alloc(1)
      if (offset) await file.read(lastByte, 0, 1, offset - 1)
      if (offset && lastByte[0] !== 10) {
        const tail = Buffer.alloc(Math.min(offset, READ_BYTES)); await file.read(tail, 0, tail.length, offset - tail.length)
        const newline = tail.lastIndexOf(10)
        carry = newline >= 0 ? tail.subarray(newline + 1) : Buffer.alloc(0)
      }
      const retainedBoundary = lastByte[0] === 10 ? offset : Math.max(0, offset - Math.max(1, carry.length))
      flushChildren(retainedBoundary, remaining.size > 0 && !backfill && retainedBoundary > covered)
      if (!backfill) remaining.clear()
      if (initial) emit(initial, true)
      const check = (): void => {
        queued = true
        if (reading || disposed) return
        reading = true
        void (async () => {
          try {
            while (queued && !disposed) {
              queued = false
              const current = await file.stat({ bigint: true })
              if (current.size < BigInt(offset)) throw new AgentMuxError('Native status source was truncated.', 'AGENT_NATIVE_STATUS_SOURCE_CHANGED')
              const size = Number(current.size)
              if (size === offset) continue
              const start = Math.max(offset, size - READ_BYTES)
              const gap = start > offset
              const bytes = Buffer.alloc(size - start); await file.read(bytes, 0, bytes.length, start)
              if (gap) {
                gapObserved = true
                carry = Buffer.alloc(0)
                context.onUnavailable('AGENT_NATIVE_STATUS_GAP', 'Native status exceeded the observation window. The retained state and input remain available; inspect the current Session.')
              }
              const skipped = gap ? (bytes.indexOf(10) < 0 ? bytes.length : bytes.indexOf(10) + 1) : 0
              const recordStart = gap ? start + skipped : offset - carry.length
              const data = Buffer.concat([carry, bytes.subarray(skipped)])
              let from = 0
              for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, from)) {
                const line = data.subarray(from, end), recordOffset = recordStart + from
                from = end + 1
                if (!line.length) continue
                const value = JSON.parse(decoder.decode(line))
                if (observeChildren) collect(value, true)
                const evidence = codexTurnRecordEvidence(value, sourceId, handle.sessionId, recordOffset, latest)
                if (evidence === null) throw new AgentMuxError('The appended native turn status is unknown. No completion was inferred.', 'AGENT_NATIVE_STATUS_UNCONFIRMED')
                if (evidence) {
                  latest = evidence
                  if (latest.state === 'ended') flushChildren(recordOffset + line.length + 1)
                  emit(latest)
                }
              }
              flushChildren(recordStart + from)
              carry = data.subarray(from); offset = size
              if (carry.length > READ_BYTES) {
                gapObserved = true
                carry = Buffer.alloc(0)
                context.onUnavailable('AGENT_NATIVE_STATUS_GAP', 'A native status record exceeded the observation window. The retained state and input remain available.')
              }
            }
          } catch (error) { unavailable(error) }
          finally { reading = false }
        })()
      }
      observer = await observeNativeJsonlHistory({ source: { providerId: 'codex', nativeSessionId: handle.sessionId },
        transcriptPath: handle.transcriptPath, workspacePath: context.workspacePath, command: '', args: context.args, env: {}, signal: context.signal,
        onChange: observation => observation.kind === 'invalidated' ? check() : unavailable(new AgentMuxError(observation.message, observation.code)) })
      const currentPath = await lstat(handle.transcriptPath, { bigint: true })
      if (!currentPath.isFile() || currentPath.dev !== stat.dev || currentPath.ino !== stat.ino) {
        throw new AgentMuxError('Native status source changed during watch setup.', 'AGENT_NATIVE_STATUS_SOURCE_CHANGED')
      }
      context.signal.addEventListener('abort', dispose, { once: true })
      context.signal.throwIfAborted()
      if (!initial) context.onUnavailable('AGENT_NATIVE_STATUS_GAP', 'The recent native history does not confirm the current main turn.')
      check() // Close the initial read -> watch setup gap.
      const { onSubagentRecoveryUnavailable } = context
      if (backfill && observeChildren) {
        recovery = new AbortController()
        void recoverSubagents({ nativeSessionId: handle.sessionId, transcriptPath: handle.transcriptPath,
          workspacePath: context.workspacePath, signal: recovery.signal }, stat, retainedBoundary, [...remaining.values()], cursor)
          .then(({ confirmed, issue, lastOrdinal }) => {
            if (disposed) return
            if (lastOrdinal !== undefined) childOrdinal = Math.max(childOrdinal ?? lastOrdinal, lastOrdinal)
            recovering = false
            gapObserved ||= !!issue
            publishChildren(context, confirmed.filter(child => remaining.has(child.nativeAgentId) &&
              child.observedAt > (overlapping.get(child.nativeAgentId) ?? 0)),
              issue ? undefined : gapObserved ? checkpoint(retainedBoundary, lastOrdinal) : checkpoint(offset - carry.length))
            overlapping.clear()
            remaining.clear()
            if (issue) onSubagentRecoveryUnavailable?.(issue)
          }).catch(error => {
            recovering = false
            gapObserved = true
            overlapping.clear()
            remaining.clear()
            if (!disposed && !context.signal.aborted) onSubagentRecoveryUnavailable?.(
              error instanceof Error ? error.message : 'The retained native child outcomes could not be read.')
          })
      }
      return { dispose }
    } catch (error) { dispose(); throw error }
  }
}

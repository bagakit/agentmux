import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { codexNativeSourceId, codexTurnRecordEvidence, readCodexTurnSnapshot, visitCodexChildActivity, type CodexEvidenceContext, type CodexPromptEvidence } from './turn-evidence.js'
import type { NativeJsonlHistoryReader } from '../jsonl-history-services.js'
import type { NativeProviderError } from '../provider-error.js'

type CodexSessionStatus = {
  recordId: string
  nativeTurnId: string
  turnModelId?: string
  nativeRecordId?: string
  initialSnapshot?: true
  sequence?: number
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
  onSubagentCompletion?(completion: SubagentCompletion): void
  onSubagentRecoveryUnavailable?(message: string): void
  onUnavailable(code: string, message: string): void
}
type SubagentCompletion = { nativeSessionId: string; nativeAgentId: string; observedAt: number; startReceiptId?: string }
type RetainedStatusHistory = Pick<NativeJsonlHistoryReader<never, unknown>, 'readPrevious' | 'verifyUnchanged' | 'close'> & {
  readonly sourceIdentity: Readonly<{ dev: number; ino: number }>
}
type HistoryObservation = { kind: 'invalidated' } | { kind: 'unavailable'; code: string; message: string }

const READ_BYTES = 512 * 1024

function status(evidence: CodexPromptEvidence | null, context: CodexEvidenceContext): CodexSessionStatus | null {
  if (!evidence?.nativeTurnId || evidence.state === 'idle' || context.nativePromptPredecessor?.evidenceId === evidence.id) return null
  return { recordId: evidence.id, nativeTurnId: evidence.nativeTurnId,
    ...(evidence.turnModelId ? { turnModelId: evidence.turnModelId } : {}),
    ...(evidence.nativeRecordId ? { nativeRecordId: evidence.nativeRecordId } : {}),
    ...(evidence.nativeOrdinal === undefined ? {} : { sequence: evidence.nativeOrdinal }),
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
    unsettled: NonNullable<StatusContext['unsettledSubagents']>
  ) {
    const history = await openNativeHistory(historyContext)
    try {
      const identity = history.sourceIdentity
      if (BigInt(identity.dev) !== source.dev || BigInt(identity.ino) !== source.ino) {
        throw new AgentMuxError('The retained child history no longer identifies the original native source.', 'AGENT_NATIVE_STATUS_SOURCE_CHANGED')
      }
      await history.verifyUnchanged()
      const remaining = new Map(unsettled.map(child => [child.nativeAgentId, child]))
      const completions: SubagentCompletion[] = []
      // Reverse reading consumes the newest activity once, including interactions
      // that did not send another SubagentStart. Never renew a replay's native time.
      const newest = (nativeAgentId: string, observedAt?: number) => {
        const child = remaining.get(nativeAgentId)
        if (!child) return
        remaining.delete(nativeAgentId)
        if (observedAt !== undefined && observedAt >= child.observedAt) {
          completions.push({ nativeSessionId: historyContext.nativeSessionId, nativeAgentId, observedAt, startReceiptId: child.hookReceiptId })
        }
      }
      while (remaining.size) {
        const entry = await history.readPrevious()
        if (!entry) break
        if (entry.end <= retainedBoundary) visitCodexChildActivity(entry.value, historyContext.nativeSessionId, newest)
      }
      await history.verifyUnchanged()
      return completions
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
      const recoveringIds = context.unsettledSubagents && new Set(context.unsettledSubagents.map(child => child.nativeAgentId))
      // A forward read can contain a wait followed by a new interaction. Publish
      // only the latest receipt per child in this read, independently of the main turn.
      const children = new Map<string, number>()
      const collect = (nativeAgentId: string, observedAt?: number) => {
        if (observedAt === undefined) children.delete(nativeAgentId)
        else children.set(nativeAgentId, observedAt)
      }
      const flushChildren = () => {
        for (const [nativeAgentId, observedAt] of children) {
          context.onSubagentCompletion?.({ nativeSessionId: handle.sessionId, nativeAgentId, observedAt })
        }
        children.clear()
      }
      const snapshot = await readCodexTurnSnapshot(sourceContext, context.onSubagentCompletion && (value => {
        visitCodexChildActivity(value, handle.sessionId, collect)
      }))
      if (!snapshot) throw new AgentMuxError('The current native turn status is unknown. No completion was inferred.', 'AGENT_NATIVE_STATUS_UNCONFIRMED')
      if (snapshot.sourceId !== sourceId) throw new AgentMuxError('Native status source changed during the read.', 'AGENT_NATIVE_STATUS_SOURCE_CHANGED')
      const initial = snapshot.state === 'no-recent-turn' ? null : snapshot
      latest = initial
      if (initial) emit(initial, true)
      // Known starts are settled by verified reverse recovery, never by the bounded tail.
      for (const id of recoveringIds ?? []) children.delete(id)
      flushChildren()
      const live = (nativeAgentId: string, observedAt?: number) => {
        recoveringIds?.delete(nativeAgentId)
        collect(nativeAgentId, observedAt)
      }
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
                if (context.onSubagentCompletion) visitCodexChildActivity(value, handle.sessionId, live)
                const evidence = codexTurnRecordEvidence(value, sourceId, handle.sessionId, recordOffset, latest)
                if (evidence === null) throw new AgentMuxError('The appended native turn status is unknown. No completion was inferred.', 'AGENT_NATIVE_STATUS_UNCONFIRMED')
                if (evidence) {
                  latest = evidence
                  emit(latest)
                }
              }
              flushChildren()
              carry = data.subarray(from); offset = size
              if (carry.length > READ_BYTES) {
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
      const { unsettledSubagents, onSubagentCompletion, onSubagentRecoveryUnavailable } = context
      if (unsettledSubagents?.length && onSubagentCompletion) {
        recovery = new AbortController()
        void recoverSubagents({ nativeSessionId: handle.sessionId, transcriptPath: handle.transcriptPath,
          workspacePath: context.workspacePath, signal: recovery.signal }, stat, retainedBoundary, unsettledSubagents)
          .then(completions => {
            if (!disposed) for (const completion of completions) {
              if (recoveringIds?.has(completion.nativeAgentId)) onSubagentCompletion(completion)
            }
          }).catch(error => {
            if (!disposed && !context.signal.aborted) onSubagentRecoveryUnavailable?.(
              error instanceof Error ? error.message : 'The retained native child outcomes could not be read.')
          })
      }
      return { dispose }
    } catch (error) { dispose(); throw error }
  }
}

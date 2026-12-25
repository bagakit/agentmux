import type { DatabaseSync } from 'node:sqlite'
import type { AgentPromptSubmissionRecord, AgentTimelineItem, AgentMuxStoredAgentSession } from './types.js'
import type { AgentMuxRetiredAgentSession } from './agent-session-store.js'
import { sessionRuntimeAddress } from './agent-session-database.js'
import { parsePromptSubmissionRecord } from './prompt-submission-record.js'
import { capturedStream, readCapturedProcessPage } from './captured-history.js'
import { parseCapturedBody } from './captured-body.js'
import { isColdFrame } from './captured-cold-file.js'
import { normalizeAgentTimelineItem } from './session-timeline.js'
import { conversationRevision } from './conversation-stream.js'
import { AgentMuxError } from './errors.js'

export const archiveSessionSource = Symbol('archiveSessionSource')
export type ArchiveRecord = { kind: 'event' | 'input' | 'gap'; [key: string]: unknown }

function invalid(): never {
  throw new AgentMuxError('The selected Session history changed or is inconsistent. Keep the original database and retry the archive.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
}

function externalAuthor(author: AgentTimelineItem['authorExternal']) {
  if (!author) return
  const { connectionId, actor, externalConversationId, externalMessageId } = author
  return { connectionId, actor, externalConversationId, externalMessageId }
}

function inputRecord(value: AgentPromptSubmissionRecord, recordId: string): ArchiveRecord {
  const { admission, terminalPromptSubmission: terminal, launch } = value
  const { intent, native, submissionId, operationId, acknowledged, notApplied, uncertainTurn } = admission ?? {}
  const message = intent?.message ?? launch?.message
  const prompt = intent?.prompt ?? launch?.prompt
  const question = message?.questionReply
  return { kind: 'input', recordId, runId: value.run.runId,
    submissionId: submissionId ?? terminal?.submissionId ?? launch?.input.submissionId,
    operationId, claimedAt: admission?.nativeTurnCut?.claimedAt, inputKey: admission?.inputKey ?? launch?.key,
    messageId: intent?.messageId, prompt, userContent: message?.userContent, systemContext: message?.systemContext,
    authorHuman: message?.authorHuman, authorAgentSessionId: message?.authorAgentSessionId, authorExternal: externalAuthor(message?.authorExternal),
    notificationId: message?.a2aNotificationId, inputImages: message?.inputImages, textSource: intent?.textInputSource,
    question: question && { source: question.source, turnId: question.turnId, recordId: question.recordId, questionIds: question.questionIds },
    ...(prompt === undefined && { gap: 'ORIGINAL_PROMPT_UNAVAILABLE' }),
    transport: launch?.delivery ?? admission?.transport ?? 'pty', native: value.nativeSource?.nativeHandle,
    acknowledged, notApplied, uncertainTurn, launchState: launch?.state ?? admission?.launch?.outcome,
    launchReceipt: launch?.receipt ?? admission?.launch?.receipt, nativeAdmission: native?.outcome,
    terminal: terminal && { payload: terminal.payload, submit: terminal.submit },
    nativeResult: value.nativeResult, semanticIdle: value.semanticIdle }
}

// Keep authoritative identity and order, never tool arguments, results or a private execution plan.
function event(item: Partial<AgentTimelineItem>, sequence: number, firstSequence: number, revision: string, latest = false): ArchiveRecord {
  const { id, kind, source, status, createdAt, updatedAt, eventName, toolName, activityState, turnOutcome,
    inputOrigin, inputRef, inputSubmission, authorHuman, authorAgentSessionId } = item
  const message = kind === 'user_message' || kind === 'assistant_message' && latest && status !== 'streaming' ||
    kind === 'system_message' && !!item.a2aNotificationId && !!inputRef
  return { kind: 'event', sequence, firstSequence, recordId: id, sourceRevision: revision, type: kind, source, status,
    createdAt, updatedAt, eventName, toolName, activityState, turnOutcome, inputOrigin, inputRef, inputSubmission,
    authorHuman, authorAgentSessionId, ...(message && { content: item.content, authorExternal: externalAuthor(item.authorExternal),
      notificationId: item.a2aNotificationId, inputImages: item.inputImages, questionReply: item.questionReply }) }
}

function* timeline(db: DatabaseSync, id: string, epoch: string, throughSequence: number): Generator<ArchiveRecord> {
  const original = db.prepare('SELECT item_json,revision FROM captured_record_versions WHERE session_id=? AND epoch=? AND sequence=? AND record_id=?')
  const head = db.prepare('SELECT latest_sequence FROM captured_record_heads WHERE session_id=? AND epoch=? AND record_id=? AND first_sequence=?')
  let afterSequence = 0
  while (afterSequence < throughSequence) {
    // A zero detail budget selects existing headers without opening a segment.
    // A short in-flight event can have only an inline body and no header.
    const page = readCapturedProcessPage(db, id, { epoch, throughSequence, afterSequence, limit: 16 }, 0)
    if (!page.records.length) invalid()
    for (const entry of page.records) {
      const { sequence, firstSequence, revision } = entry
      if (sequence !== ++afterSequence) invalid()
      if ('processHeader' in entry) {
        yield event(entry.processHeader.item, sequence, firstSequence, revision)
        continue
      }
      let item: AgentTimelineItem | null
      if ('bodyBytes' in entry) {
        const row = original.get(id, epoch, sequence, entry.recordId)
        if (!row || row.revision !== revision) invalid()
        if (row.item_json instanceof Uint8Array && isColdFrame(row.item_json)) {
          yield { kind: 'gap', code: 'COLD_EVENT_HEADER_UNAVAILABLE', recordId: entry.recordId, sequence, firstSequence, sourceRevision: revision }
          continue
        }
        item = normalizeAgentTimelineItem(parseCapturedBody(db, row, {}))
        if (item.id !== entry.recordId) invalid()
      } else item = entry.item
      if (!item) {
        yield { kind: 'gap', code: 'CAPTURED_VERSION_RETIRED', recordId: 'recordId' in entry ? entry.recordId : undefined,
          sequence, firstSequence, sourceRevision: revision }
        continue
      }
      if (item.agentSessionId !== id || conversationRevision(item) !== revision) invalid()
      const selected = head.get(id, epoch, item.id, firstSequence)
      if (!selected || Number(selected.latest_sequence) < sequence) invalid()
      yield event(item, sequence, firstSequence, revision, selected.latest_sequence === sequence)
    }
  }
}

export function archiveSource(db: DatabaseSync, id: string, active: AgentMuxStoredAgentSession | null,
  retired: AgentMuxRetiredAgentSession | null, originals: AgentPromptSubmissionRecord[],
  promptRecordId: (value: AgentPromptSubmissionRecord) => string) {
  const session = active ?? retired!
  const history = active ?? retired?.history
  const hasTable = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
  const stream = hasTable('captured_streams') ? capturedStream(db, id) : undefined
  const ready = stream?.state === 'ready'
  const gaps = ready ? JSON.parse(stream.gaps_json) : [{ code: 'CAPTURED_STREAM_UNCONFIRMED' }]
  const metadata = { agentSessionId: id, hostId: session.hostId, runId: session.run.runId,
    incarnation: String(db.prepare('SELECT incarnation FROM identity').get()!.incarnation), runtimeId: sessionRuntimeAddress(db)?.runtimeId,
    state: active ? 'active' : 'retired', retiredAt: active ? undefined : retired?.observedAt,
    providerId: history?.providerId, workspacePath: history?.workspacePath,
    native: history?.nativeHandle, originalSession: history?.nativeHandle ? 'unchecked' : 'locator-unavailable', createdAt: history?.createdAt,
    semanticState: active?.semanticStatus?.state, stateObservedAt: active?.semanticStatus?.observedAt,
    captured: ready ? { epoch: stream.epoch, throughSequence: stream.sequence, revision: stream.revision, origin: stream.origin } : null,
    gaps, excluded: ['provider-native-files', 'native-only-results', 'intermediate-reply-bodies', 'tool-details', 'external-resources', 'uncommitted-inputs'] }
  function* records(): Generator<ArchiveRecord> {
    const key = (value: AgentPromptSubmissionRecord) => JSON.stringify([value.run.runId, promptRecordId(value)])
    const fallback = new Map(originals.map(value => [key(value), value]))
    // A prepared first input may have no admission yet. Keep the original bytes
    // and delivery state without inventing an admission or a transport ACK.
    if (active?.initialInput?.key) {
      const first = { agentSessionId: id, run: active.initialInput.key.expectedRun, launch: active.initialInput }
      if (!fallback.has(key(first))) fallback.set(key(first), first)
    }
    if (hasTable('prompt_admissions')) {
      // Keyset pages release the SQLite read statement before compression and output.
      const rows = db.prepare(`SELECT run_id,record_id,json FROM prompt_admissions
        WHERE session_id=? AND (run_id,record_id)>(?,?) ORDER BY run_id,record_id LIMIT 16`)
      let run = '', recordId = ''
      for (;;) {
        const page = rows.all(id, run, recordId)
        for (const row of page) {
          const value = parsePromptSubmissionRecord(JSON.parse(String(row.json)))
          run = String(row.run_id)
          recordId = String(row.record_id)
          if (value.agentSessionId !== id || value.run.runId !== run || promptRecordId(value) !== recordId) invalid()
          fallback.delete(key(value))
          yield inputRecord(value, recordId)
        }
        if (page.length < 16) break
      }
    }
    for (const value of fallback.values()) yield inputRecord(value, promptRecordId(value))
    if (ready) yield* timeline(db, id, stream.epoch, stream.sequence)
  }
  return { metadata, records: records() }
}

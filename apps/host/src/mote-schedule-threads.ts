import { DatabaseSync } from 'node:sqlite'
import { closeSync, openSync, statSync } from 'node:fs'
import { agentInputDeliveryKey, AgentMuxError, continuousProgressRequestDigest, projectContinuousProgressInputFacts, type AgentMuxClient, type AgentMuxRunRef } from '@agentmux/core'
import { AutomaticInputNotDispatchedError } from './automatic-input-not-dispatched.js'
import { formatAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { createScheduleHistoryBuckets, moteScheduleInputOperationId, scheduleEventRecapLimit, scheduleHistoryPageSize, type MoteInternalSchedule, type MoteWorkOccurrence, type MoteWorkPublication, type ScheduleHistoryEntry, type ScheduleHistoryQuery, type ScheduleHistoryReading } from '@agentmux/core/schedule-rpc'

type Thread = { generation: number; executor: string; preparedOccurrenceAt?: number; sessionId?: string; inputEpoch?: string }
type Claim = { threadId: string; sessionId: string; run: AgentMuxRunRef; inputEpoch?: string;
  recap: { text: string; truncated: boolean }; accepted?: { runId: string; delivery: 'native-admitted' | 'terminal-confirmed' } }
type Client = Pick<AgentMuxClient, 'ensureAgentContinuity' | 'inspectAgentCreation' | 'inspectAgentInput' |
  'submitAgentPrompt' | 'rejoinAgentInputWaiting' | 'listHostExecutors' | 'readAgentInputEpoch' |
  'retainAgentIdentity' | 'readAgentIdentity' | 'adoptAgentIdentitySession'>
export type WorkspaceScheduleThread = { kind: 'workspace'; thread: 'reuse'; space: NonNullable<import('@agentmux/core').ContinuousProgressLoop['threadSpace']> }
export type InternalScheduleThread = MoteInternalSchedule | WorkspaceScheduleThread
type Options = {
  path: string
  client(): Client
  resource(work: InternalScheduleThread): Promise<{ path: string; executors(): readonly string[] }>
  launch(work: InternalScheduleThread, operationId: string, executor: string, assertCurrent: () => Promise<void>, inputEpoch?: string): Promise<string>
}
const stable = (label: string, input: unknown) => label + '-' + continuousProgressRequestDigest(input)
const unconfirmed = (message: string): never => { throw new AgentMuxError(message, 'MOTE_SCHEDULE_THREAD_UNCONFIRMED') }

/** Host-owned Thread generations and claimed input addresses. Core remains the input and Run owner. */
export function createMoteScheduleThreads({ path, client, resource, launch }: Options) {
  function write<T>(operation: (db: DatabaseSync) => T): T {
    closeSync(openSync(path, 'a', 0o600))
    const db = new DatabaseSync(path)
    try {
      db.exec(`PRAGMA synchronous=EXTRA;
        CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS inputs (schedule TEXT NOT NULL, occurrence INTEGER NOT NULL, body TEXT NOT NULL,
          accepted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(schedule,occurrence));`)
      return operation(db)
    } finally { db.close() }
  }
  function read<T>(operation: (db: DatabaseSync) => T): T | null {
    try { statSync(path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inputs'").get()) return null
      return operation(db)
    } finally { db.close() }
  }
  const decode = <T>(row: Record<string, unknown> | undefined): T | null => row ? JSON.parse(String(row.body)) as T : null
  const thread = (id: string) => read(db => decode<Thread>(db.prepare('SELECT body FROM threads WHERE id=?').get(id)))
  const saveThread = (id: string, record: Thread) => write(db => db.prepare(
    'INSERT INTO threads VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(id, JSON.stringify(record)))
  const claimAt = (id: string, time: number) => read(db => decode<Claim>(
    db.prepare('SELECT body FROM inputs WHERE schedule=? AND occurrence=?').get(id, time)))

  const originalThreadId = (work: InternalScheduleThread, scheduleId: string, at: number) =>
    stable('mote-schedule-thread', [scheduleId, work.thread === 'reuse' ? null : at])

  function rejoinSession(id: string, session: { agentSessionId: string; run: AgentMuxRunRef }, assertCurrent: () => Promise<void>) {
    return client().ensureAgentContinuity({ agentSessionId: session.agentSessionId, expectedRun: session.run,
      operationId: stable('thread-rejoin', [id, session.agentSessionId, session.run.runId]), trigger: 'input' }, { assertCurrent })
  }

  async function choose(preferred: () => readonly string[], previous?: string) {
    const inventory = await client().listHostExecutors({ refresh: true })
    const healthy = inventory.executors.filter(item => item.availability === 'available').map(item => item.executorId)
    const priorities = preferred()
    const available = (priorities.length ? priorities : healthy).filter(id => healthy.includes(id))
    return available.find(id => id !== previous) ?? available[0] ??
      unconfirmed('No configured schedule Executor is currently available. Keep this Thread and review the saved priorities.')
  }

  async function prepareThread(work: InternalScheduleThread, id: string, occurrenceAt: number, executors: () => readonly string[], assertCurrent: () => Promise<void>, initial?: { sessionId: string; path: string; agentId?: string }) {
    let original = thread(id)
    if (initial && (!original || initial.agentId && original.sessionId !== undefined && original.sessionId !== initial.sessionId)) {
      const source = await client().inspectAgentCreation(initial.sessionId)
      if ((source.kind !== 'agent' && source.kind !== 'retired-agent') || source.agentSessionId !== initial.sessionId ||
          (source.kind === 'agent' && source.workspacePath !== initial.path))
        return unconfirmed('The original migrated Session is unconfirmed. Keep its exact identity before accepting a successor.')
      if (source.kind === 'agent') {
        await assertCurrent()
        original = { generation: original?.generation ?? 0, executor: source.executorId, sessionId: source.agentSessionId, preparedOccurrenceAt: occurrenceAt }
        saveThread(id, original)
      } else if (initial.agentId && !original) {
        return unconfirmed('The Agent’s current Session retired before its original Thread binding could be confirmed.')
      }
    }
    if (original?.sessionId) {
      const source = await client().inspectAgentCreation(original.sessionId)
      if (source.kind === 'agent') {
        await assertCurrent()
        if (original.preparedOccurrenceAt !== occurrenceAt) {
          original = { ...original, preparedOccurrenceAt: occurrenceAt }
          saveThread(id, original)
        }
        const resumed = await rejoinSession(id, source, assertCurrent)
        if (resumed.kind === 'resumed' || resumed.kind === 'reattachable') return resumed.session
        const ended = resumed.kind === 'unavailable' && ['run-ended', 'run-missing'].includes(resumed.evidence.kind) &&
          ['native-conversation-absent', 'provider-resume-unsupported'].includes(resumed.reason)
        if (!ended && resumed.kind !== 'retired') return unconfirmed('The original Thread recovery is unconfirmed. Its inputs and Session are retained.')
      } else if (source.kind !== 'retired-agent') return unconfirmed('The original Thread creation is still unconfirmed.')
    }
    if (!original || original.sessionId) {
      const executor = await choose(executors, original?.executor)
      const inputEpoch = await client().readAgentInputEpoch()
      await assertCurrent()
      original = { generation: original ? original.generation + 1 : 0, executor, preparedOccurrenceAt: occurrenceAt, ...(inputEpoch === undefined ? {} : { inputEpoch }) }
      saveThread(id, original)
    }
    await assertCurrent()
    const creationOperationId = stable('thread-open', [id, original.generation])
    const sessionId = await launch(work, creationOperationId, original.executor, assertCurrent, original.inputEpoch)
    const source = await client().inspectAgentCreation(sessionId)
    if (source.kind === 'agent' || source.kind === 'retired-agent') {
      if (source.agentSessionId !== sessionId) return unconfirmed('The original Thread creation points to another Session.')
      await assertCurrent()
      if (initial?.agentId && source.kind === 'agent') {
        const adopted = await client().adoptAgentIdentitySession({ agentId: initial.agentId, previousSessionId: initial.sessionId,
          successorSessionId: sessionId, creationOperationId })
        if (adopted.currentSessionId !== sessionId) return unconfirmed('The Agent has a confirmed Session from another continuation. Its Thread is retained.')
      }
      saveThread(id, { ...original, sessionId })
      if (source.kind === 'agent') return source
    }
    return unconfirmed('The original Thread Agent has not confirmed a live creation.')
  }

  const key = (claim: Claim, operationId: string) => ({
    kind: 'prompt' as const, agentSessionId: claim.sessionId, expectedRun: claim.run, submissionId: operationId
  })
  function deliveryOf(receipt: Awaited<ReturnType<Client['inspectAgentInput']>>, claim: Claim, operationId: string) {
    if (receipt?.persistence !== 'confirmed' || receipt.key.kind !== 'prompt' ||
        receipt.key.agentSessionId !== claim.sessionId || receipt.key.expectedRun.runId !== claim.run.runId ||
        receipt.key.submissionId !== operationId) return undefined
    if (receipt.status === 'not-applied' || receipt.status === 'stopped')
      return { state: 'refused' } as const
    const delivery = receipt.status === 'terminal-confirmed' ? 'terminal-confirmed'
      : receipt.status === 'admitted' || receipt.status === 'launch-carried' ? 'native-admitted' : undefined
    if (delivery) return { state: 'accepted', accepted: { delivery, runId: agentInputDeliveryKey(receipt.control).expectedRun.runId } } as const
  }

  return {
    resource,
    async retainAgentIdentity(target: { agentSessionId: string; hostId: string; providerId: string; workspacePath: string }) {
      const source = await client().inspectAgentCreation(target.agentSessionId)
      if (source.kind !== 'agent' || source.agentSessionId !== target.agentSessionId || source.hostId !== target.hostId ||
          source.providerId !== target.providerId || source.workspacePath !== target.workspacePath)
        return unconfirmed('The original Agent identity could not be confirmed on this Host.')
      return (await client().retainAgentIdentity(source.agentSessionId)).agentId
    },
    hasUnpreparedOccurrence(work: InternalScheduleThread, scheduleId: string, at: number, previous?: MoteWorkPublication) {
      try {
        if (claimAt(scheduleId, at)) return false
        const id = originalThreadId(work, scheduleId, at)
        const generation = thread(id)
        // Older records cannot identify an in-flight preparation. Keep the original occurrence.
        if (generation) return generation.preparedOccurrenceAt !== undefined && generation.preparedOccurrenceAt !== at
        return previous?.conversationId !== id
      }
      catch { return false }
    },
    async dispatch(work: InternalScheduleThread, body: string, tick: MoteWorkOccurrence & { previous?: MoteWorkPublication }, assertCurrent: () => Promise<void>, report: boolean, expectedPath: string, authorizeNewInput?: () => Promise<void>, originalSessionId?: string, agentId?: string): Promise<Omit<MoteWorkPublication, 'operationId' | 'occurrenceAt'>> {
      const assertDispatchAllowed = async () => {
        await authorizeNewInput?.()
        await assertCurrent()
      }
      const { scheduleId, occurrenceAt, previous } = tick
      const operationId = moteScheduleInputOperationId(scheduleId, occurrenceAt)
      let claim = claimAt(scheduleId, occurrenceAt)
      const threadId = claim?.threadId ?? originalThreadId(work, scheduleId, occurrenceAt)
      if (!claim) {
        if (previous?.conversationId === threadId && !thread(threadId))
          return unconfirmed('The saved Thread generation is unavailable. Restore its original Host records to continue this arrangement.')
        const original = await resource(work)
        if (original.path !== expectedPath) return unconfirmed('The original schedule execution directory changed. Keep this arrangement and its Thread.')
        await assertDispatchAllowed()
        const identity = agentId ? await client().readAgentIdentity(agentId) : null
        if (agentId && identity?.agentId !== agentId) return unconfirmed('The current Session for the scheduled Agent is unconfirmed.')
        const targetSessionId = identity?.currentSessionId ?? originalSessionId
        const session = await prepareThread(work, threadId, occurrenceAt, original.executors, assertDispatchAllowed,
          targetSessionId ? { sessionId: targetSessionId, path: expectedPath, ...(agentId ? { agentId } : {}) } : undefined)
        if (session.workspacePath !== original.path) return unconfirmed('The Thread execution directory differs from its original execution resource.')
        claim = { threadId, sessionId: session.agentSessionId, run: session.run, ...(session.inputEpoch ? { inputEpoch: session.inputEpoch } : {}),
          recap: { text: body.slice(0, scheduleEventRecapLimit), truncated: body.length > scheduleEventRecapLimit } }
        await assertCurrent()
        write(db => db.prepare('INSERT INTO inputs(schedule,occurrence,body) VALUES (?,?,?)').run(scheduleId, occurrenceAt, JSON.stringify(claim)))
      }
      const reference = { conversationId: claim.threadId, messageId: operationId, agentSessionId: claim.sessionId }
      if (claim.accepted) return { ...reference, runId: claim.accepted.runId }
      const exact = key(claim, operationId)
      let receipt = await client().inspectAgentInput({ key: exact })
      await assertCurrent()
      const inputContext = { assertCurrent: assertDispatchAllowed, scheduledThreadContinuation: true as const }
      const needsSession = receipt?.control.waiting?.reason === 'session-resume-needed'
      if (!receipt || receipt.persistence === 'confirmed' && receipt.control.state === 'enabled' &&
          (receipt.continuation === 'rejoin-wait' || needsSession)) {
        const source = await client().inspectAgentCreation(claim.sessionId)
        if (source.kind === 'retired-agent' && !receipt) throw new AutomaticInputNotDispatchedError('The original Thread Agent retired before Core saved this input.')
        if (source.kind === 'agent' && source.agentSessionId === claim.sessionId && source.workspacePath === expectedPath &&
            (source.run.runId !== claim.run.runId || needsSession)) {
          await assertDispatchAllowed()
          const recovered = await rejoinSession(threadId, source, assertDispatchAllowed)
          if (recovered.kind !== 'resumed' && recovered.kind !== 'reattachable')
            return unconfirmed(`The original Thread Session recovery is ${'reason' in recovered ? recovered.reason : recovered.kind}; the original input is retained.`)
        }
      }
      if (receipt?.persistence === 'confirmed' && receipt.continuation) {
        await assertDispatchAllowed()
        receipt = await client().rejoinAgentInputWaiting({ ref: receipt.ref, scope: 'wake-only' }, inputContext)
      } else if (!receipt) {
        const note = report
          ? renderAmuxProtocol('schedule-input', 'mote-thread-report', { schedule: scheduleId, occurrence: String(occurrenceAt), operation: operationId, thread: threadId })
          : renderAmuxProtocol('schedule-input', 'mote-thread', { thread: threadId })
        const predecessor = previous?.conversationId === claim.threadId && previous.agentSessionId && previous.agentSessionId !== claim.sessionId
          ? renderAmuxProtocol('schedule-input', 'mote-thread-predecessor', { session: previous.agentSessionId, operation: previous.messageId })
          : undefined
        await assertDispatchAllowed()
        const submitted = await client().submitAgentPrompt({ agentSessionId: claim.sessionId, expectedRun: claim.run,
          operationId, prompt: body, agentMuxNote: formatAmuxTriggerNote('calendar', [note, predecessor].filter(Boolean).join('\n\n')), authorHuman: false, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate',
          ...(claim.inputEpoch === undefined ? {} : { inputEpoch: claim.inputEpoch }) }, inputContext)
        receipt = submitted && 'control' in submitted ? submitted : await client().inspectAgentInput({ key: exact })
      }
      const outcome = deliveryOf(receipt, claim, operationId)
      if (outcome?.state === 'refused') throw new AutomaticInputNotDispatchedError('Core confirmed this Thread occurrence was not delivered.')
      if (!outcome) {
        const reason = receipt?.control.waiting?.reason
        return unconfirmed('The original Thread input has not been confirmed. Its exact occurrence and Run are retained for reconciliation.' +
          (reason ? ' ' + reason : ''))
      }
      const confirmed = { ...claim, accepted: outcome.accepted }
      write(db => db.prepare('UPDATE inputs SET body=?,accepted=1 WHERE schedule=? AND occurrence=?').run(JSON.stringify(confirmed), scheduleId, occurrenceAt))
      return { ...reference, runId: outcome.accepted.runId }
    },
    async reportingInput(scheduleId: string, occurrenceAt: number, operationId: string) {
      const claim = claimAt(scheduleId, occurrenceAt)
      if (!claim || operationId !== moteScheduleInputOperationId(scheduleId, occurrenceAt)) return null
      if (claim.accepted) return { agentSessionId: claim.sessionId, runId: claim.accepted.runId }
      const outcome = deliveryOf(await client().inspectAgentInput({ key: key(claim, operationId) }), claim, operationId)
      return outcome?.state === 'accepted' ? { agentSessionId: claim.sessionId, runId: outcome.accepted.runId } : null
    },
    async readHistory(query: ScheduleHistoryQuery, signal?: AbortSignal, latest?: MoteWorkPublication): Promise<ScheduleHistoryReading> {
      const { scheduleId, from, to } = query
      const cursorPrefix = stable('thread-history', [scheduleId, from, to, ...(query.bucketStarts ? [query.bucketStarts] : [])]) + '_'
      const cursor = query.cursor ? Number(query.cursor.slice(cursorPrefix.length)) : to
      if (!Number.isSafeInteger(cursor) || cursor < from || cursor > to || (query.cursor && query.cursor !== cursorPrefix + cursor))
        throw new AgentMuxError('The cursor does not belong to the original Thread history window.', 'INVALID_CONTROL_REQUEST')
      const limit = scheduleHistoryPageSize(query)
      const rows = read(db => db.prepare(
        'SELECT occurrence,body FROM inputs WHERE schedule=? AND accepted=1 AND occurrence>=? AND occurrence<? ORDER BY occurrence DESC LIMIT ?'
      ).all(scheduleId, from, cursor, limit + 1)) ?? []
      const result: ScheduleHistoryReading = { coverage: latest && !claimAt(scheduleId, latest.occurrenceAt)?.accepted ? 'unconfirmed' : 'recorded-inputs', entries: [],
        nextCursor: rows.length > limit ? cursorPrefix + rows[limit - 1]!.occurrence : null }
      const grouped = query.bucketStarts && createScheduleHistoryBuckets(query.bucketStarts, to)
      for (const row of rows.slice(0, limit)) {
        signal?.throwIfAborted()
        const claim = decode<Claim>(row)!
        const occurrenceAt = Number(row.occurrence)
        const operationId = moteScheduleInputOperationId(scheduleId, occurrenceAt)
        const { delivery, runId } = claim.accepted!
        let nativeResult: ScheduleHistoryEntry['nativeResult'] = { state: 'unknown' }
        try {
          const receipt = await client().inspectAgentInput({ key: key(claim, operationId) })
          const original = receipt?.admission
          const outcome = deliveryOf(receipt, claim, operationId)
          if (receipt && original?.admission && outcome?.state === 'accepted' && outcome.accepted.runId === runId) {
            const delivered = agentInputDeliveryKey(receipt.control)
            if (delivered.kind === 'prompt' && original.run.runId === runId && original.agentSessionId === claim.sessionId)
              nativeResult = projectContinuousProgressInputFacts(original, original.admission, delivered).nativeResult
            else result.coverage = 'unconfirmed'
          } else result.coverage = 'unconfirmed'
        } catch {
          result.coverage = 'unconfirmed'
        }
        signal?.throwIfAborted()
        if (grouped) grouped.add(occurrenceAt, delivery, nativeResult.state, claim.recap.text)
        else result.entries.push({ occurrenceAt, operationId, agentSessionId: claim.sessionId,
          threadId: claim.threadId, runId, delivery, nativeResult, recap: claim.recap })
      }
      if (grouped) result.buckets = grouped.finish()
      return result
    }
  }
}

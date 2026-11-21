import { DatabaseSync } from 'node:sqlite'
import { closeSync, openSync, statSync } from 'node:fs'
import { agentInputDeliveryKey, AgentMuxError, continuousProgressRequestDigest, type AgentMuxClient, type AgentMuxRunRef } from '@agentmux/core'
import { AutomaticInputNotDispatchedError } from './automatic-input-not-dispatched.js'
import { formatAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { moteScheduleInputOperationId, scheduleEventRecapLimit, type MoteInternalSchedule, type MoteWorkOccurrence, type MoteWorkPublication, type ScheduleHistoryEntry, type ScheduleHistoryQuery, type ScheduleHistoryReading } from '@agentmux/core/schedule-rpc'

type Thread = { generation: number; executor: string; sessionId?: string; inputEpoch?: string }
type Claim = { threadId: string; sessionId: string; run: AgentMuxRunRef; inputEpoch?: string;
  recap: { text: string; truncated: boolean }; accepted?: { runId: string; delivery: 'native-admitted' | 'terminal-confirmed' } }
type Client = Pick<AgentMuxClient, 'ensureAgentContinuity' | 'inspectAgentCreation' | 'inspectAgentInput' |
  'submitAgentPrompt' | 'rejoinAgentInputWaiting' | 'listHostExecutors' | 'readAgentInputEpoch'>
type Options = {
  path: string
  client(): Client
  resource(work: MoteInternalSchedule): Promise<{ path: string; executors(): readonly string[] }>
  launch(work: MoteInternalSchedule, operationId: string, executor: string, assertCurrent: () => Promise<void>, inputEpoch?: string): Promise<string>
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

  async function choose(preferred: () => readonly string[], previous?: string) {
    const inventory = await client().listHostExecutors({ refresh: true })
    const healthy = inventory.executors.filter(item => item.availability === 'available').map(item => item.executorId)
    const priorities = preferred()
    const available = (priorities.length ? priorities : healthy).filter(id => healthy.includes(id))
    return available.find(id => id !== previous) ?? available[0] ??
      unconfirmed('No configured Mote Executor is currently available. Keep this Thread and review the saved priorities.')
  }

  async function prepareThread(work: MoteInternalSchedule, id: string, executors: () => readonly string[], assertCurrent: () => Promise<void>) {
    let original = thread(id)
    if (original?.sessionId) {
      const source = await client().inspectAgentCreation(original.sessionId)
      if (source.kind === 'agent') {
        await assertCurrent()
        const resumed = await client().ensureAgentContinuity({ agentSessionId: source.agentSessionId, expectedRun: source.run,
          operationId: stable('thread-rejoin', [id, source.agentSessionId, source.run.runId]), trigger: 'input' }, { assertCurrent })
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
      original = { generation: original ? original.generation + 1 : 0, executor, ...(inputEpoch === undefined ? {} : { inputEpoch }) }
      saveThread(id, original)
    }
    await assertCurrent()
    const sessionId = await launch(work, stable('thread-open', [id, original.generation]), original.executor, assertCurrent, original.inputEpoch)
    const source = await client().inspectAgentCreation(sessionId)
    if (source.kind === 'agent' || source.kind === 'retired-agent') {
      if (source.agentSessionId !== sessionId) return unconfirmed('The original Thread creation points to another Session.')
      await assertCurrent()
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
    async dispatch(work: MoteInternalSchedule, body: string, tick: MoteWorkOccurrence & { previous?: MoteWorkPublication }, assertCurrent: () => Promise<void>, report: boolean, expectedPath: string): Promise<Omit<MoteWorkPublication, 'operationId' | 'occurrenceAt'>> {
      const { scheduleId, occurrenceAt, previous } = tick
      const operationId = moteScheduleInputOperationId(scheduleId, occurrenceAt)
      let claim = claimAt(scheduleId, occurrenceAt)
      const threadId = claim?.threadId ?? stable('mote-schedule-thread', [scheduleId, work.thread === 'reuse' ? null : occurrenceAt])
      if (!claim) {
        const original = await resource(work)
        if (original.path !== expectedPath) return unconfirmed('The original Mote execution directory changed. Keep this arrangement and its Thread.')
        const session = await prepareThread(work, threadId, original.executors, assertCurrent)
        if (session.workspacePath !== original.path) return unconfirmed('The Thread execution directory differs from its original Mote resource.')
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
      if (receipt?.persistence === 'confirmed' && receipt.continuation) {
        receipt = await client().rejoinAgentInputWaiting({ ref: receipt.ref, scope: 'wake-only' }, { assertCurrent })
      } else if (!receipt) {
        const source = await client().inspectAgentCreation(claim.sessionId)
        if (source.kind === 'retired-agent') throw new AutomaticInputNotDispatchedError('The original Thread Agent retired before Core saved this input.')
        const note = report
          ? renderAmuxProtocol('schedule-input', 'mote-thread-report', { schedule: scheduleId, occurrence: String(occurrenceAt), operation: operationId, thread: threadId })
          : renderAmuxProtocol('schedule-input', 'mote-thread', { thread: threadId })
        const predecessor = previous?.conversationId === claim.threadId && previous.agentSessionId && previous.agentSessionId !== claim.sessionId
          ? renderAmuxProtocol('schedule-input', 'mote-thread-predecessor', { session: previous.agentSessionId, operation: previous.messageId })
          : undefined
        const submitted = await client().submitAgentPrompt({ agentSessionId: claim.sessionId, expectedRun: claim.run,
          operationId, prompt: body, agentMuxNote: formatAmuxTriggerNote('calendar', [note, predecessor].filter(Boolean).join('\n\n')), authorHuman: false, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate',
          ...(claim.inputEpoch === undefined ? {} : { inputEpoch: claim.inputEpoch }) }, { assertCurrent })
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
    async readHistory(query: ScheduleHistoryQuery): Promise<ScheduleHistoryReading> {
      const { scheduleId, from, to } = query
      const base = { coverage: 'recorded-inputs' as const, entries: [] as ScheduleHistoryEntry[], nextCursor: null }
      const cursorPrefix = stable('thread-history', [scheduleId, from, to]) + '_'
      const cursor = query.cursor ? Number(query.cursor.slice(cursorPrefix.length)) : to
      if (!Number.isSafeInteger(cursor) || cursor < from || cursor > to || (query.cursor && query.cursor !== cursorPrefix + cursor))
        return unconfirmed('The cursor does not belong to the original Thread history window.')
      return read(db => {
        if (query.bucketStarts) {
          const buckets = query.bucketStarts.flatMap((start, index) => {
            const end = query.bucketStarts![index + 1] ?? to
            const grouped = db.prepare(`SELECT json_extract(body,'$.accepted.delivery') AS delivery,COUNT(*) AS count,
              MIN(occurrence) AS firstAt,MAX(occurrence) AS lastAt FROM inputs
              WHERE schedule=? AND accepted=1 AND occurrence>=? AND occurrence<? GROUP BY delivery`).all(scheduleId, start, end)
            return grouped.length ? [{ from: start, to: end, groups: grouped.map(row => ({
              delivery: row.delivery as ScheduleHistoryEntry['delivery'], nativeState: 'unknown' as const,
              count: Number(row.count), firstAt: Number(row.firstAt), lastAt: Number(row.lastAt), originalLabel: null
            })) }] : []
          })
          return { ...base, buckets }
        }
        const limit = query.limit ?? 25
        const rows = db.prepare('SELECT occurrence,body FROM inputs WHERE schedule=? AND accepted=1 AND occurrence>=? AND occurrence<? ORDER BY occurrence DESC LIMIT ?')
          .all(scheduleId, from, cursor, limit + 1)
        const entries = rows.slice(0, limit).map(row => {
          const claim = decode<Claim>(row)!
          const occurrenceAt = Number(row.occurrence)
          return { occurrenceAt, operationId: moteScheduleInputOperationId(scheduleId, occurrenceAt), agentSessionId: claim.sessionId,
            threadId: claim.threadId, runId: claim.accepted!.runId, delivery: claim.accepted!.delivery, nativeResult: { state: 'unknown' as const }, recap: claim.recap }
        })
        return { ...base, entries, nextCursor: rows.length > limit ? cursorPrefix + entries.at(-1)!.occurrenceAt : null }
      }) ?? (query.bucketStarts ? { ...base, buckets: [] } : base)
    }
  }
}

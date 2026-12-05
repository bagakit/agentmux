import { DatabaseSync } from 'node:sqlite'
import { closeSync, openSync, statSync } from 'node:fs'
import { agentInputDeliveryKey, AgentMuxError, continuousProgressRequestDigest, projectContinuousProgressInputFacts, type AgentMuxClient, type AgentMuxRunRef } from '@agentmux/core'
import { AutomationQueue } from '@agentmux/cadence'
import { moteTargetKey } from './mote-main-observation.js'
import { AutomaticInputNotDispatchedError } from './automatic-input-not-dispatched.js'
import { formatAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { createScheduleHistoryBuckets, moteScheduleInputOperationId, scheduleEventRecapLimit, scheduleHistoryPageSize, type MoteInternalSchedule, type MoteWorkOccurrence, type MoteWorkPublication, type ScheduleHistoryEntry, type ScheduleHistoryQuery, type ScheduleHistoryReading } from '@agentmux/core/schedule-rpc'

type Thread = { moteId?: string; generation: number; executor: string; preparedOccurrenceAt?: number; preparedScheduleId?: string; sessionId?: string; inputEpoch?: string }
type ThreadReference = { session: string; operation: string }
type Claim = { threadId: string; persistent?: true; predecessor?: ThreadReference; sessionId: string; run: AgentMuxRunRef; inputEpoch?: string;
  recap: { text: string; truncated: boolean }; accepted?: { runId: string; delivery: 'native-admitted' | 'terminal-confirmed' } }
type Client = Pick<AgentMuxClient, 'ensureAgentContinuity' | 'inspectAgentCreation' | 'inspectAgentInput' |
  'submitAgentPrompt' | 'rejoinAgentInputWaiting' | 'listHostExecutors' | 'readAgentInputEpoch' |
  'readAgentIdentity' | 'adoptAgentIdentitySession'>
export type WorkspaceScheduleThread = { kind: 'workspace'; thread: 'reuse'; space: NonNullable<import('@agentmux/core').ContinuousProgressLoop['threadSpace']> }
export type InternalScheduleThread = MoteInternalSchedule | WorkspaceScheduleThread
type Options = {
  path: string
  client(): Client
  resource(work: InternalScheduleThread): Promise<{ path: string; moteId?: string; executors(): readonly string[] }>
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
        CREATE TABLE IF NOT EXISTS thread_receipts (thread TEXT PRIMARY KEY, schedule TEXT NOT NULL, occurrence INTEGER NOT NULL);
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
    work.thread === 'shared' ? stable('mote-automation-thread', moteTargetKey(work.mote))
      : stable('mote-schedule-thread', [scheduleId, work.thread === 'reuse' ? null : at])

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

  async function prepareThread(work: InternalScheduleThread, id: string, { scheduleId, occurrenceAt }: MoteWorkOccurrence, executors: () => readonly string[], assertCurrent: (sessionId?: string) => Promise<void>, initial?: { sessionId: string; path: string; agentId?: string }, moteId?: string) {
    const preparation = { ...(moteId ? { moteId } : {}), preparedOccurrenceAt: occurrenceAt, ...(work.thread === 'shared' ? { preparedScheduleId: scheduleId } : {}) }
    let original = thread(id)
    if (work.thread === 'shared' && original && original.moteId !== moteId)
      return unconfirmed('The shared Thread belongs to another Mote identity. Check the original Home before continuing.')
    if (initial && (!original || initial.agentId && original.sessionId !== undefined && original.sessionId !== initial.sessionId)) {
      const source = await client().inspectAgentCreation(initial.sessionId)
      if ((source.kind !== 'agent' && source.kind !== 'retired-agent') || source.agentSessionId !== initial.sessionId ||
          (source.kind === 'agent' && source.workspacePath !== initial.path))
        return unconfirmed('The original migrated Session is unconfirmed. Keep its exact identity before accepting a successor.')
      if (source.kind === 'agent') {
        await assertCurrent()
        original = { generation: original?.generation ?? 0, executor: source.executorId, sessionId: source.agentSessionId, ...preparation }
        saveThread(id, original)
      } else if (initial.agentId && !original) {
        return unconfirmed('The Agent’s current Session retired before its original Thread binding could be confirmed.')
      }
    }
    if (original?.sessionId) {
      const source = await client().inspectAgentCreation(original.sessionId)
      if (source.kind === 'agent') {
        await assertCurrent(source.agentSessionId)
        if (original.preparedOccurrenceAt !== occurrenceAt || original.preparedScheduleId !== preparation.preparedScheduleId) {
          original = { ...original, ...preparation }
          saveThread(id, original)
        }
        const resumed = await rejoinSession(id, source, () => assertCurrent(source.agentSessionId))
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
      original = { generation: original ? original.generation + 1 : 0, executor, ...preparation, ...(inputEpoch === undefined ? {} : { inputEpoch }) }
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

  async function inputFacts(claim:Claim, operationId:string) {
    const receipt=await client().inspectAgentInput({key:key(claim,operationId)})
    const original=receipt?.admission
    const outcome=deliveryOf(receipt,claim,operationId)
    if (!receipt || !original?.admission || outcome?.state!=='accepted' || outcome.accepted.runId!==claim.accepted?.runId) return
    const delivered=agentInputDeliveryKey(receipt.control)
    if (delivered.kind==='prompt' && original.run.runId===claim.accepted.runId && original.agentSessionId===claim.sessionId)
      return projectContinuousProgressInputFacts(original,original.admission,delivered)
  }

  // Only identity crosses a generation. Recap and input history stay scoped to the original rule.
  function predecessorFor(db: DatabaseSync, threadId: string, sessionId: string) {
    const entry = db.prepare(`SELECT schedule,occurrence,json_extract(body,'$.sessionId') AS session FROM thread_receipts
      JOIN inputs USING(schedule,occurrence) WHERE thread=? AND accepted=1 AND json_extract(body,'$.threadId')=thread`).get(threadId)
    if (typeof entry?.session === 'string' && entry.session !== sessionId)
      return { session: entry.session, operation: moteScheduleInputOperationId(String(entry.schedule), Number(entry.occurrence)) }
  }

  function confirm(scheduleId: string, occurrenceAt: number, claim: Claim, accepted: NonNullable<Claim['accepted']>) {
    const confirmed = { ...claim, accepted }
    write(db => {
      db.exec('BEGIN IMMEDIATE')
      db.prepare('UPDATE inputs SET body=?,accepted=1 WHERE schedule=? AND occurrence=?').run(JSON.stringify(confirmed), scheduleId, occurrenceAt)
      // Receipts can settle out of order. Compare the original append positions
      // in this transaction, never the independent rule clocks or receipt time.
      if (claim.persistent) db.prepare(`INSERT INTO thread_receipts VALUES (?,?,?)
        ON CONFLICT(thread) DO UPDATE SET schedule=excluded.schedule,occurrence=excluded.occurrence
        WHERE (SELECT rowid FROM inputs WHERE schedule=excluded.schedule AND occurrence=excluded.occurrence) >
          (SELECT rowid FROM inputs WHERE schedule=thread_receipts.schedule AND occurrence=thread_receipts.occurrence)`)
        .run(claim.threadId, scheduleId, occurrenceAt)
      db.exec('COMMIT')
    })
    return confirmed
  }

  const occurrenceOf = (claim: Claim | null) => claim
    ? { threadId: claim.threadId, agentSessionId: claim.sessionId, accepted: Boolean(claim.accepted) } as { threadId:string; agentSessionId:string; accepted:boolean; refused?:true }
    : undefined

  const queue = new AutomationQueue()
  const pending = new Map<string, Promise<unknown>>()
  const owner = {
    resource,
    async executionFacts(scheduleId:string,at:number) {
      const claim=claimAt(scheduleId,at)
      if (claim?.accepted) return inputFacts(claim,moteScheduleInputOperationId(scheduleId,at))
    },
    ownsInput(scheduleId:string, at:number, threadId:string, sessionId:string, runId:string) {
      const input=claimAt(scheduleId,at)
      if (!input?.persistent || input.threadId!==threadId || input.sessionId!==sessionId ||
        input.accepted?.runId!==runId || thread(threadId)?.sessionId!==sessionId) return false
      return !!read(db=>db.prepare('SELECT 1 FROM thread_receipts WHERE thread=? AND schedule=? AND occurrence=?')
        .get(threadId,scheduleId,at))
    },
    inspectOccurrence(scheduleId: string, occurrenceAt: number) {
      return occurrenceOf(claimAt(scheduleId, occurrenceAt))
    },
    async reconcileOccurrence(scheduleId: string, occurrenceAt: number) {
      const claim = claimAt(scheduleId, occurrenceAt)
      if (!claim || claim.accepted) return occurrenceOf(claim)
      const operationId = moteScheduleInputOperationId(scheduleId, occurrenceAt)
      const receipt = await client().inspectAgentInput({ key: key(claim, operationId) })
      const outcome = deliveryOf(receipt, claim, operationId)
      if (outcome?.state === 'refused') return { ...occurrenceOf(claim)!, refused:true as const }
      return occurrenceOf(outcome?.state === 'accepted' ? confirm(scheduleId, occurrenceAt, claim, outcome.accepted) : claim)
    },
    hasUnpreparedOccurrence(work: InternalScheduleThread, scheduleId: string, at: number, previous?: MoteWorkPublication) {
      try {
        if (claimAt(scheduleId, at)) return false
        const id = originalThreadId(work, scheduleId, at)
        const generation = thread(id)
        // Older records cannot identify an in-flight preparation. Keep the original occurrence.
        if (generation) return generation.preparedOccurrenceAt !== undefined &&
          (generation.preparedOccurrenceAt !== at || work.thread === 'shared' && generation.preparedScheduleId !== scheduleId)
        return previous?.conversationId !== id
      }
      catch { return false }
    },
    async dispatch(work: InternalScheduleThread, body: string, tick: MoteWorkOccurrence & { previous?: MoteWorkPublication },
      assertCurrent: () => Promise<void>, report: boolean, expectedPath: string, authorizeNewInput?: () => Promise<void>,
      originalSessionId?: string, agentId?: string, verifySession?: (sessionId: string) => Promise<void>,
      beforeSubmit?: (ref: { threadId: string; agentSessionId: string }) => void
    ): Promise<Omit<MoteWorkPublication, 'operationId' | 'occurrenceAt'>> {
      const assertDispatchAllowed = async (sessionId?: string) => {
        if (sessionId !== undefined) await verifySession?.(sessionId)
        await authorizeNewInput?.()
        await assertCurrent()
      }
      const { scheduleId, occurrenceAt, previous } = tick
      const operationId = moteScheduleInputOperationId(scheduleId, occurrenceAt)
      let claim = claimAt(scheduleId, occurrenceAt)
      const threadId = originalThreadId(work, scheduleId, occurrenceAt)
      if (claim && claim.threadId !== threadId)
        return unconfirmed('This occurrence belongs to another Thread. Check its original target and input receipt.')
      if (!claim) {
        if (previous?.conversationId === threadId && !thread(threadId))
          return unconfirmed('The saved Thread generation is unavailable. Restore its original Host records to continue this arrangement.')
        const original = await resource(work)
        if (original.path !== expectedPath) return unconfirmed('The original schedule execution directory changed. Keep this arrangement and its Thread.')
        await assertDispatchAllowed()
        const identity = agentId ? await client().readAgentIdentity(agentId) : null
        if (agentId && identity?.agentId !== agentId) return unconfirmed('The current Session for the scheduled Agent is unconfirmed.')
        const targetSessionId = identity?.currentSessionId ?? originalSessionId
        const session = await prepareThread(work, threadId, tick, original.executors, assertDispatchAllowed,
          targetSessionId ? { sessionId: targetSessionId, path: expectedPath, ...(agentId ? { agentId } : {}) } : undefined,original.moteId)
        if (session.workspacePath !== original.path) return unconfirmed('The Thread execution directory differs from its original execution resource.')
        if (agentId && (await client().readAgentIdentity(agentId))?.currentSessionId !== session.agentSessionId)
          return unconfirmed('The Agent changed its current Session before this occurrence was claimed.')
        await verifySession?.(session.agentSessionId)
        await assertCurrent()
        claim = write(db => {
          const persistent = work.kind === 'internal' && work.thread !== 'per-occurrence'
          const predecessor = persistent ? predecessorFor(db, threadId, session.agentSessionId) : undefined
          const input: Claim = { threadId, ...(persistent ? { persistent: true } : {}), ...(predecessor ? { predecessor } : {}),
            sessionId: session.agentSessionId, run: session.run, ...(session.inputEpoch ? { inputEpoch: session.inputEpoch } : {}),
            recap: { text: body.slice(0, scheduleEventRecapLimit), truncated: body.length > scheduleEventRecapLimit } }
          db.prepare('INSERT INTO inputs(schedule,occurrence,body) VALUES (?,?,?)').run(scheduleId, occurrenceAt, JSON.stringify(input))
          return input
        })
      }
      const reference = { conversationId: claim.threadId, messageId: operationId, agentSessionId: claim.sessionId }
      if (claim.accepted) return { ...reference, runId: claim.accepted.runId }
      const exact = key(claim, operationId)
      let receipt = await client().inspectAgentInput({ key: exact })
      await assertCurrent()
      const sessionId = claim.sessionId
      const assertInputAllowed = () => assertDispatchAllowed(sessionId)
      const inputContext = { assertCurrent: assertInputAllowed, scheduledThreadContinuation: true as const }
      const needsSession = receipt?.control.waiting?.reason === 'session-resume-needed'
      if (!receipt || receipt.persistence === 'confirmed' && receipt.control.state === 'enabled' &&
          (receipt.continuation === 'rejoin-wait' || needsSession)) {
        const source = await client().inspectAgentCreation(claim.sessionId)
        if (source.kind === 'retired-agent' && !receipt) throw new AutomaticInputNotDispatchedError('The original Thread Agent retired before Core saved this input.')
        if (source.kind === 'agent' && source.agentSessionId === claim.sessionId && source.workspacePath === expectedPath &&
            (source.run.runId !== claim.run.runId || needsSession)) {
          await assertInputAllowed()
          const recovered = await rejoinSession(threadId, source, assertInputAllowed)
          if (recovered.kind !== 'resumed' && recovered.kind !== 'reattachable')
            return unconfirmed(`The original Thread Session recovery is ${'reason' in recovered ? recovered.reason : recovered.kind}; the original input is retained.`)
        }
      }
      if (receipt?.persistence === 'confirmed' && receipt.continuation) {
        await assertInputAllowed()
        receipt = await client().rejoinAgentInputWaiting({ ref: receipt.ref, scope: 'wake-only' }, inputContext)
      } else if (!receipt) {
        const note = report
          ? renderAmuxProtocol('schedule-input', 'mote-thread-report', { schedule: scheduleId, occurrence: String(occurrenceAt), operation: operationId, thread: threadId })
          : renderAmuxProtocol('schedule-input', 'mote-thread', { thread: threadId })
        const prior = claim.predecessor ?? (work.thread !== 'shared' && previous?.conversationId === claim.threadId && previous.agentSessionId &&
          previous.agentSessionId !== claim.sessionId ? { session: previous.agentSessionId, operation: previous.messageId } : undefined)
        const predecessor = prior && renderAmuxProtocol('schedule-input', 'mote-thread-predecessor', prior)
        await assertInputAllowed()
        beforeSubmit?.({ threadId, agentSessionId: claim.sessionId })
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
      confirm(scheduleId, occurrenceAt, claim, outcome.accepted)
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
          const facts=await inputFacts(claim,operationId)
          if (facts) nativeResult=facts.nativeResult
          else result.coverage='unconfirmed'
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

  return {
    ...owner,
    isDispatching(work: InternalScheduleThread, scheduleId: string, occurrenceAt: number) {
      return pending.has(originalThreadId(work, scheduleId, occurrenceAt))
    },
    async dispatch(...args: Parameters<typeof owner.dispatch>) {
      const [work, , tick] = args
      // Schedule and Hook checks have separate lifetimes. Serialize from lookup through
      // receipt at their common destination, rechecking every caller after queueing.
      const id = originalThreadId(work, tick.scheduleId, tick.occurrenceAt)
      const dispatching = queue.enqueue([id], () => owner.dispatch(...args))
      pending.set(id, dispatching)
      try { return (await dispatching)! }
      finally { if (pending.get(id) === dispatching) pending.delete(id) }
    }
  }
}

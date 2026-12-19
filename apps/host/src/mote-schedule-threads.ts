import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { closeSync, openSync, statSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { agentInputDeliveryKey, AgentMuxError, continuousProgressRequestDigest, projectContinuousProgressInputFacts, type AgentMuxClient, type AgentMuxRunRef, type ContinuousProgressInputReference } from '@agentmux/core'
import { assertScheduleInputEpoch, conversationKey, createInputPreparations, currentRecipient, type ConversationOwners, type InternalScheduleThread, type MoteAutomationWork } from './automation-conversation.js'
export type { InternalScheduleThread, WorkspaceScheduleThread } from './automation-conversation.js'
import { AutomationQueue } from '@agentmux/cadence'
import { moteTargetKey } from './mote-main-observation.js'
import { AutomaticInputNotDispatchedError } from './automatic-input-not-dispatched.js'
import { formatAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { createScheduleHistoryBuckets, moteScheduleInputOperationId, scheduleEventRecapLimit, scheduleHistoryPageSize, type MoteWorkOccurrence, type MoteWorkPublication, type ScheduleHistoryEntry, type ScheduleHistoryQuery, type ScheduleHistoryReading } from '@agentmux/core/schedule-rpc'

type Thread = { home?: string; joinable?: boolean; moteId?: string; generation: number; executor: string; preparedOccurrenceAt?: number; preparedScheduleId?: string; sessionId?: string; inputEpoch?: string;
  preparation?: { owner: string; pid: number } }
type ThreadReference = { session: string; operation: string }
type Claim = ({ threadId: string; conversationId?: never; persistent?: true } |
  { conversationId: string; threadId?: never; persistent?: never }) & { predecessor?: ThreadReference; sessionId: string; run: AgentMuxRunRef; inputEpoch?: string;
  /** Only this preparation can change its Session. Consumed before handing the input to Core. */
  preparedAgentId?: string
  submission?: { owner: string; pid: number; phase: 'authorizing' | 'submitted' }
  /** Frozen dispatch on a retired Run. Its effect is still unknown. */
  retainedRunId?: string
  recap: { text: string; truncated: boolean }; accepted?: { runId: string; delivery: 'native-admitted' | 'terminal-confirmed' } }
type SubmissionStart = { state: 'started'; claim: Claim } | { state: 'lost' }
type ThreadInput = ContinuousProgressInputReference['inputKey']
type SubmittedThread = { threadId: string | null; agentSessionId: string; inputKey?: ThreadInput }
type InputPreparation = ReturnType<ReturnType<typeof createInputPreparations>['begin']>
type ThreadOccurrence = MoteWorkOccurrence & {
  preparation?: InputPreparation
  inputEpoch?: string
  previous?: MoteWorkPublication
  recheck?: 'pending' | 'overdue'
  threadInput?: ThreadInput | null
  checkpoint?(input: ThreadInput, action: 'reserve' | 'release'): Promise<void>
}
type DispatchArguments = [
  work: InternalScheduleThread, body: string, tick: ThreadOccurrence,
  assertCurrent: () => Promise<void>, report: boolean, expectedPath: string, authorizeNewInput?: () => Promise<void>,
  originalSessionId?: string, agentId?: string, verifySession?: (sessionId: string) => Promise<void>,
  beforeSubmit?: (ref: { threadId?: string; inputKey: ThreadInput }) => void | Promise<void>
]
type Client = Pick<AgentMuxClient, 'ensureAgentContinuity' | 'inspectAgentCreation' | 'inspectAgentInput' |
  'submitAgentPrompt' | 'rejoinAgentInputWaiting' | 'listHostExecutors' | 'readAgentInputEpoch' |
  'readAgentIdentity' | 'adoptAgentIdentitySession'> & Partial<Pick<AgentMuxClient,'isObservingAgentInput'>>
type Options = {
  owners?: ConversationOwners
  path: string
  client(): Client
  resource(work: InternalScheduleThread): Promise<{ path: string; moteId?: string; executors(): readonly string[] }>
  launch(work: InternalScheduleThread, operationId: string, executor: string, assertCurrent: () => Promise<void>, inputEpoch?: string): Promise<string>
}
const stable = (label: string, input: unknown) => label + '-' + continuousProgressRequestDigest(input)
const unconfirmed = (message: string): never => { throw new AgentMuxError(message, 'MOTE_SCHEDULE_THREAD_UNCONFIRMED') }
const isConstraint = (error: unknown) => {
  const code = String((error as { code?: unknown })?.code ?? '')
  return code.startsWith('SQLITE_CONSTRAINT') || /constraint failed|unique constraint/iu.test(String(error))
}
const processExited = (pid: number) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return false }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' }
}

/** Host-owned Thread generations and claimed input addresses. Core remains the input and Run owner. */
export function createMoteScheduleThreads({ path, client, resource, launch, owners }: Options) {
  const ownerId = `${process.pid}:${randomUUID()}`
  function write<T>(operation: (db: DatabaseSync) => T): T {
    closeSync(openSync(path, 'a', 0o600))
    const db = new DatabaseSync(path)
    try {
      db.exec(`PRAGMA synchronous=EXTRA;
        CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS thread_receipts (thread TEXT PRIMARY KEY, schedule TEXT NOT NULL, occurrence INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS inputs (schedule TEXT NOT NULL, occurrence INTEGER NOT NULL, body TEXT NOT NULL,
          accepted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(schedule,occurrence));
        CREATE INDEX IF NOT EXISTS pending_conversation ON inputs(
          coalesce(json_extract(body,'$.threadId'),json_extract(body,'$.conversationId'))) WHERE accepted=0;`)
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

  async function reserveThreadPreparation(id: string, original: Thread): Promise<Thread> {
    let current = original
    for (let attempt = 0; attempt < 80; attempt++) {
      if (current.sessionId) return current
      const preparation = current.preparation
      if (!preparation || preparation.owner === ownerId || processExited(preparation.pid)) {
        const next = { ...current, preparation: { owner: ownerId, pid: process.pid } }
        const changed = write(db => db.prepare('UPDATE threads SET body=? WHERE id=? AND body=?')
          .run(JSON.stringify(next), id, JSON.stringify(current)).changes)
        if (changed) return next
      }
      await delay(25)
      const refreshed = thread(id)
      if (!refreshed) return unconfirmed('The original Thread preparation disappeared. Restore its Host record before continuing.')
      current = refreshed
    }
    return unconfirmed('Another Host process is still preparing this Thread. Keep the original occurrence for reconciliation.')
  }

  function completeThreadPreparation(id: string, prepared: Thread, sessionId: string) {
    const { preparation: _, ...withoutPreparation } = prepared
    const completed = { ...withoutPreparation, sessionId }
    const changed = write(db => db.prepare('UPDATE threads SET body=? WHERE id=? AND body=?')
      .run(JSON.stringify(completed), id, JSON.stringify(prepared)).changes)
    if (changed) return completed
    const current = thread(id)
    if (current?.sessionId) return current
    return unconfirmed('The original Thread preparation changed before its Session was recorded.')
  }

  function replacePending(scheduleId: string, at: number, original: Claim, next: Claim) {
    const replaced = write(db => db.prepare(`UPDATE inputs SET body=?
      WHERE schedule=? AND occurrence=? AND accepted=0 AND body=?`)
      .run(JSON.stringify(next), scheduleId, at, JSON.stringify(original)).changes)
    if (!replaced) return unconfirmed('The original input changed while preparing its recipient.')
  }

  function reserveSubmission(scheduleId: string, at: number, original: Claim) {
    const next = { ...original, submission: { owner: ownerId, pid: process.pid, phase: 'authorizing' as const } }
    const changed = write(db => db.prepare(`UPDATE inputs SET body=?
      WHERE schedule=? AND occurrence=? AND accepted=0 AND body=?`)
      .run(JSON.stringify(next), scheduleId, at, JSON.stringify(original)).changes)
    return changed ? next : claimAt(scheduleId, at)
  }

  function markSubmissionStarted(scheduleId: string, at: number, original: Claim) {
    if (original.submission?.owner !== ownerId || original.submission.phase !== 'authorizing') return { state: 'lost' } as const
    const { preparedAgentId, ...bound } = original
    const next = { ...bound, submission: { ...original.submission, phase: 'submitted' as const } }
    const changed = write(db => db.prepare(`UPDATE inputs SET body=?
      WHERE schedule=? AND occurrence=? AND accepted=0 AND body=?`)
      .run(JSON.stringify(next), scheduleId, at, JSON.stringify(original)).changes)
    return changed ? { state: 'started', claim: next } as const : { state: 'lost' } as const
  }

  function clearSubmission(scheduleId: string, at: number, original: Claim) {
    if (!original.submission || original.submission.owner !== ownerId || original.submission.phase !== 'authorizing') return
    const { submission: _, ...next } = original
    return write(db => db.prepare(`UPDATE inputs SET body=?
      WHERE schedule=? AND occurrence=? AND accepted=0 AND body=?`)
      .run(JSON.stringify(next), scheduleId, at, JSON.stringify(original)).changes === 1)
  }

  function releaseStaleSubmission(scheduleId: string, at: number, original: Claim) {
    if (!original.submission || original.submission.phase !== 'authorizing' || !processExited(original.submission.pid)) return original
    const { submission: _, ...next } = original
    const changed = write(db => db.prepare(`UPDATE inputs SET body=?
      WHERE schedule=? AND occurrence=? AND accepted=0 AND body=?`)
      .run(JSON.stringify(next), scheduleId, at, JSON.stringify(original)).changes)
    return changed ? next : null
  }

  async function waitForSubmissionReceipt(claim: Claim, operationId: string) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const receipt = await client().inspectAgentInput({ key: key(claim, operationId) })
      if (receipt) return receipt
      await delay(25)
    }
  }

  // Old rows did not attest the audience. Their original policy still works,
  // but they cannot be joined by address without a fresh, scoped preparation.
  function existingThread(work: MoteAutomationWork, id: string, moteId?: string) {
    const saved = thread(id)
    if (!moteId || !saved?.joinable || saved.moteId !== moteId || saved.home !== moteTargetKey(work.mote))
      throw new AgentMuxError('Choose a reusable internal Thread from this Mote Home.', 'CONTROL_PERMISSION_DENIED')
    return saved
  }

  function rejoinSession(id: string, session: { agentSessionId: string; run: AgentMuxRunRef }, assertCurrent: () => Promise<void>) {
    return client().ensureAgentContinuity({ agentSessionId: session.agentSessionId, expectedRun: session.run,
      operationId: stable('thread-rejoin', [id, session.agentSessionId, session.run.runId]), trigger: 'input' }, { assertCurrent })
  }

  async function choose(preferred: () => readonly string[], previous?: string) {
    const inventory = await client().listHostExecutors({ refresh: true })
    // The Host defers profile-specific command checks to the original creation.
    // A preview (including nextId) is optional and never reserves a profile.
    const candidates = inventory.executors.filter(item => item.rotation
      ? (item.availability === 'unknown' || item.availability === 'available') && item.rotation.profiles.some(profile => !profile.disabled)
      : item.availability === 'available').map(item => item.executorId)
    const priorities = preferred()
    const available = priorities.length ? priorities.filter(id => candidates.includes(id)) : candidates
    return available.find(id => id !== previous) ?? available[0] ??
      unconfirmed('No configured schedule Executor is currently available. Keep this Thread and review the saved priorities.')
  }

  const threadCreation = (id: string, generation: number) => stable('thread-open', [id, generation])

  async function prepareThread(work: InternalScheduleThread, id: string, { scheduleId, occurrenceAt, inputEpoch }: ThreadOccurrence,
    home: Awaited<ReturnType<Options['resource']>>, assertCurrent: (sessionId?: string) => Promise<void>,
    initial?: { sessionId: string; agentId?: string }) {
    const { moteId, executors } = home
    const linked = work.kind === 'internal' && work.destination?.kind === 'thread'
    const shared = linked || work.thread === 'shared'
    const preparation = { ...(moteId ? { moteId } : {}), preparedOccurrenceAt: occurrenceAt,
      preparedScheduleId: scheduleId,
      ...(work.kind === 'internal' && !initial && work.thread !== 'per-occurrence'
        ? { home:moteTargetKey(work.mote),joinable:!work.readsMessages } : {}) }
    let original = linked ? existingThread(work,id,moteId) : thread(id)
    if (shared && original && original.moteId !== moteId)
      return unconfirmed('The shared Thread belongs to another Mote identity. Check the original Home before continuing.')
    if (original && !original.sessionId) {
      assertScheduleInputEpoch(inputEpoch, await client().readAgentInputEpoch())
      if (inputEpoch === original.inputEpoch) original = await reserveThreadPreparation(id, original)
      else {
        if (work.kind !== 'internal' || initial || original.home !== moteTargetKey(work.mote) || original.moteId !== moteId ||
            original.preparedScheduleId === scheduleId && original.preparedOccurrenceAt === occurrenceAt)
          return unconfirmed('The original Thread preparation belongs to another input epoch. Check its original creation.')
        const createOperationId = threadCreation(id, original.generation)
        const source = await client().inspectAgentCreation({ createOperationId })
        const saved = source.kind === 'agent' ? source : source.kind === 'retired-agent' ? source.history : undefined
        if (!saved || saved.creation?.createOperationId !== createOperationId || saved.creation.persistence === 'unconfirmed' ||
            saved.creation.inputEpoch !== original.inputEpoch || saved.executorId !== original.executor ||
            source.hostId !== work.mote.expectedResource.hostId || saved.workspacePath !== home.path)
          return unconfirmed('The original creation and Thread identity are unconfirmed. No replacement was started.')
        if (source.kind === 'agent') assertScheduleInputEpoch(inputEpoch, source.inputEpoch)
        await assertCurrent(source.agentSessionId)
        original = completeThreadPreparation(id, original, source.agentSessionId)
        if (original.sessionId !== source.agentSessionId) return unconfirmed('The original Thread changed during creation inspection.')
      }
    }
    if (initial && (!original || initial.agentId && original.sessionId !== undefined && original.sessionId !== initial.sessionId)) {
      const source = await client().inspectAgentCreation(initial.sessionId)
      if ((source.kind !== 'agent' && source.kind !== 'retired-agent') || source.agentSessionId !== initial.sessionId ||
          (source.kind === 'agent' && source.workspacePath !== home.path))
        return unconfirmed('The original migrated Session is unconfirmed. Keep its exact identity before accepting a successor.')
      if (source.kind === 'agent') {
        assertScheduleInputEpoch(inputEpoch, source.inputEpoch)
        await assertCurrent(source.agentSessionId)
        original = { generation: original?.generation ?? 0, executor: source.executorId, sessionId: source.agentSessionId, ...preparation }
        saveThread(id, original)
      } else if (initial.agentId && !original) {
        return unconfirmed('The Agent’s current Session retired before its original Thread binding could be confirmed.')
      }
    }
    if (original?.sessionId) {
      const source = await client().inspectAgentCreation(original.sessionId)
      if (source.kind === 'agent') {
        assertScheduleInputEpoch(inputEpoch, source.inputEpoch)
        await assertCurrent(source.agentSessionId)
        if (original.preparedOccurrenceAt !== occurrenceAt || original.preparedScheduleId !== preparation.preparedScheduleId ||
            original.home !== preparation.home || original.joinable !== preparation.joinable) {
          original = { ...original, ...preparation }
          saveThread(id, original)
        }
        const resumed = await rejoinSession(id, source, () => assertCurrent(source.agentSessionId))
        if (resumed.kind === 'resumed' || resumed.kind === 'reattachable') return resumed.session
        const ended = resumed.kind === 'unavailable' && ['run-ended', 'run-missing'].includes(resumed.evidence.kind) &&
          ['native-conversation-absent', 'provider-resume-unsupported'].includes(resumed.reason)
        if (!ended && resumed.kind !== 'retired') {
          return unconfirmed(`The original Thread recovery is unconfirmed (${resumed.reason}). Its inputs and Session are retained.`)
        }
      } else if (source.kind !== 'retired-agent') return unconfirmed('The original Thread creation is still unconfirmed.')
    }
    if (!original || original.sessionId) {
      assertScheduleInputEpoch(inputEpoch, await client().readAgentInputEpoch())
      const executor = await choose(executors, original?.executor)
      await assertCurrent()
      original = { generation: original ? original.generation + 1 : 0, executor, ...preparation,
        preparation: { owner: ownerId, pid: process.pid }, ...(inputEpoch === undefined ? {} : { inputEpoch }) }
      saveThread(id, original)
    }
    await assertCurrent()
    assertScheduleInputEpoch(inputEpoch, original.inputEpoch)
    const creationOperationId = threadCreation(id, original.generation)
    const sessionId = await launch(work, creationOperationId, original.executor, assertCurrent, original.inputEpoch)
    const source = await client().inspectAgentCreation(sessionId)
    if (source.kind === 'agent' || source.kind === 'retired-agent') {
      if (source.agentSessionId !== sessionId) return unconfirmed('The original Thread creation points to another Session.')
      if (source.kind === 'agent') assertScheduleInputEpoch(inputEpoch, source.inputEpoch)
      await assertCurrent()
      if (initial?.agentId && source.kind === 'agent') {
        const adopted = await client().adoptAgentIdentitySession({ agentId: initial.agentId, previousSessionId: initial.sessionId,
          successorSessionId: sessionId, creationOperationId })
        if (adopted.currentSessionId !== sessionId) return unconfirmed('The Agent has a confirmed Session from another continuation. Its Thread is retained.')
      }
      completeThreadPreparation(id, original, sessionId)
      if (source.kind === 'agent') return source
    }
    return unconfirmed('The original Thread Agent has not confirmed a live creation.')
  }

  const key = (claim: Pick<Claim, 'sessionId' | 'run'>, operationId: string) => ({
    kind: 'prompt' as const, agentSessionId: claim.sessionId, expectedRun: claim.run, submissionId: operationId
  })
  type Receipt = Awaited<ReturnType<Client['inspectAgentInput']>>
  function originalReceipt(receipt: Receipt, claim: Pick<Claim, 'sessionId' | 'run'>, operationId: string) {
    return receipt?.persistence === 'confirmed' && isDeepStrictEqual(receipt.key, key(claim, operationId)) &&
      isDeepStrictEqual(receipt.control.ref.key, receipt.key) && isDeepStrictEqual(receipt.control.ref, receipt.ref)
  }
  function continuation(receipt: Receipt, claim: Claim, operationId: string) {
    if (claim.submission?.phase !== 'submitted' || !receipt || !originalReceipt(receipt, claim, operationId) ||
        receipt.admission || receipt.admissionFailure) return
    if (receipt.control.state === 'enabled' && receipt.status === 'waiting') {
      if (receipt.observation === 'owned' && receipt.control.waiting?.reason === 'session-resume-needed') return 'resume-session'
      if (receipt.continuation === 'rejoin-wait' && receipt.observation === 'rejoin-needed') return receipt.continuation
    }
    if (receipt.continuation === 'continue-handoff' && receipt.control.state === 'dispatch-authorized' && receipt.status === 'unknown')
      return receipt.continuation
  }
  function deliveryOf(receipt: Receipt, claim: Pick<Claim, 'sessionId' | 'run'>, operationId: string) {
    if (!receipt || !originalReceipt(receipt, claim, operationId)) return undefined
    if (receipt.status === 'not-applied' || receipt.status === 'stopped')
      return { state: 'refused' } as const
    const delivery = receipt.status === 'terminal-confirmed' ? 'terminal-confirmed'
      : receipt.status === 'admitted' || receipt.status === 'launch-carried' ? 'native-admitted' : undefined
    if (delivery) return { state: 'accepted', accepted: { delivery, runId: agentInputDeliveryKey(receipt.control).expectedRun.runId } } as const
    return { state: 'unconfirmed', receipt } as const
  }

  async function inputFacts(claim: Claim, operationId: string): Promise<ReturnType<typeof projectContinuousProgressInputFacts> | undefined> {
    const receipt = await client().inspectAgentInput({ key: key(claim, operationId) })
    const outcome = deliveryOf(receipt, claim, operationId)
    if (!receipt || !outcome) return
    const delivered = agentInputDeliveryKey(receipt.control)
    const runId = claim.accepted?.runId ?? claim.retainedRunId
    if (delivered.kind !== 'prompt' || delivered.expectedRun.runId !== runId) return
    if (!claim.accepted && outcome.state === 'refused')
      return { delivery: 'not-applied', nativeResult: { state: 'unknown' } } as const
    const original = receipt.admission
    if (outcome.state === 'accepted' && original?.admission && original.run.runId === runId && original.agentSessionId === claim.sessionId)
      return { ...projectContinuousProgressInputFacts(original, original.admission, delivered), delivery: outcome.accepted.delivery }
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
    ? { ...(claim.threadId ? {threadId:claim.threadId} : {}), agentSessionId: claim.sessionId, accepted: Boolean(claim.accepted) } as { threadId?:string; agentSessionId:string; accepted:boolean; refused?:true }
    : undefined

  function matchesSubmission(claim: Claim | null, expected: SubmittedThread, operationId: string) {
    return claim && claim.sessionId === expected.agentSessionId && (claim.threadId ?? null) === expected.threadId &&
      (!expected.inputKey || isDeepStrictEqual(key(claim, operationId), expected.inputKey))
  }

  function submittedClaim(scheduleId: string, occurrenceAt: number, inputKey?: ThreadInput | null) {
    try { return claimAt(scheduleId, occurrenceAt) }
    catch (error) {
      if (!inputKey) throw error
      return null
    }
  }

  async function inspectDetached(expected: SubmittedThread, operationId: string) {
    const { inputKey, threadId, agentSessionId } = expected
    if (!inputKey || inputKey.submissionId !== operationId || inputKey.agentSessionId !== agentSessionId) return
    const receipt = await client().inspectAgentInput({ key: inputKey })
    const outcome = deliveryOf(receipt, { sessionId: agentSessionId, run: inputKey.expectedRun }, operationId)
    return { ...(threadId && { threadId }), agentSessionId, accepted: outcome?.state === 'accepted',
      ...(outcome?.state === 'refused' && { refused: true as const }), detached: true as const }
  }

  const queue = new AutomationQueue()
  const preparations = createInputPreparations()
  const pending = new Map<string, Promise<unknown>>()
  async function serialize<T>(id:string, run:()=>Promise<T>) {
    const dispatching = queue.enqueue([id],run)
    pending.set(id,dispatching)
    try { return (await dispatching)! }
    finally { if (pending.get(id) === dispatching) pending.delete(id) }
  }

  // A later occurrence has its own authority only when the frozen dispatch
  // can no longer write to its exact delivery Run.
  async function retiredDeliveryRun(core: Client, receipt: NonNullable<Receipt>, claim: Claim, operationId: string, expectedPath: string) {
    if (receipt.status !== 'unknown' || receipt.admissionFailure ||
        receipt.continuation || (!receipt.admission && receipt.control.handoff) ||
        receipt.control.state !== 'dispatch-authorized' || !receipt.control.gateId || receipt.observation !== 'closed' ||
        !isDeepStrictEqual(receipt.control.ref, receipt.ref) || core.isObservingAgentInput?.(receipt.ref) !== false) return
    const delivery = agentInputDeliveryKey(receipt.control)
    if (delivery.kind !== 'prompt' || delivery.agentSessionId !== claim.sessionId || delivery.submissionId !== operationId) return
    const runId = delivery.expectedRun.runId
    const session = await core.inspectAgentCreation(claim.sessionId)
    if (session.kind !== 'agent' || session.agentSessionId !== claim.sessionId || session.workspacePath !== expectedPath ||
        session.inputEpoch !== claim.inputEpoch || session.run.runId === runId ||
        !session.retiredRuns.some(run => run.runId === runId)) return
    return runId
  }

  const owner = {
    resource,
    readInputEpoch: () => client().readAgentInputEpoch(),
    async validateDestination(work: MoteAutomationWork, verify: (sessionId:string) => Promise<void>): Promise<void> {
      const destination = work.destination
      if (!destination || destination.kind === 'mote') return
      const original = await resource(work)
      if (destination.kind === 'thread') {
        const saved = existingThread(work,destination.threadId,original.moteId)
        if (saved.sessionId) await verify(saved.sessionId)
        return
      }
      const target = await currentRecipient(owners,work.mote,original.moteId,destination)
      await verify(target.sessionId)
      const source = await client().inspectAgentCreation(target.sessionId)
      if (source.kind !== 'agent' || source.workspacePath !== original.path)
        return unconfirmed('Choose a private Agent in the original Mote directory.')
      await target.confirm()
    },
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
    // This path has no submission capability. Only Core can authorize waking
    // an existing wait. A missing claim, changed audience or missing receipt
    // leaves the original operation untouched.
    async resumeWaiting(work:MoteAutomationWork, scheduleId:string, occurrenceAt:number,
      expected:SubmittedThread, check:()=>Promise<void>, verify:(session:string)=>Promise<void>) {
      const address = conversationKey(work,scheduleId,occurrenceAt)
      return serialize(address,async()=>{
        const claim = submittedClaim(scheduleId,occurrenceAt,expected.inputKey)
        const operationId = moteScheduleInputOperationId(scheduleId,occurrenceAt)
        if (!claim || !matchesSubmission(claim,expected,operationId) || (claim.threadId ?? claim.conversationId)!==address)
          return inspectDetached(expected,operationId)
        if (claim.accepted) return occurrenceOf(claim)
        let receipt = await client().inspectAgentInput({key:key(claim,operationId)})
        const wake = continuation(receipt,claim,operationId)
        if (receipt && wake) {
          await check()
          const original = await resource(work)
          const recipient = work.destination && work.destination.kind!=='thread'
            ? await currentRecipient(owners,work.mote,original.moteId,work.destination) : undefined
          const assertCurrent = async()=>{
            if (recipient) {
              if (recipient.sessionId!==claim.sessionId) return unconfirmed('The original recipient changed.')
              await recipient.confirm()
            } else if (claim.persistent && thread(address)?.sessionId!==claim.sessionId)
              return unconfirmed('The original Thread has a different recipient.')
            await verify(claim.sessionId)
            await check()
          }
          await assertCurrent()
          const source = await client().inspectAgentCreation(claim.sessionId)
          if (source.kind!=='agent' || source.agentSessionId!==claim.sessionId || source.workspacePath!==original.path) return
          assertScheduleInputEpoch(claim.inputEpoch, source.inputEpoch)
          if (wake === 'resume-session' || wake === 'rejoin-wait' &&
              (source.run.runId!==claim.run.runId || receipt.control.waiting?.reason==='session-resume-needed')) {
            const result = await rejoinSession(address,source,assertCurrent)
            if (result.kind!=='resumed' && result.kind!=='reattachable') return
          }
          if (wake === 'resume-session') return
          await assertCurrent()
          receipt = await client().rejoinAgentInputWaiting({ref:receipt.ref,scope:'wake-only'},
            {assertCurrent,scheduledThreadContinuation:true})
        }
        const outcome = deliveryOf(receipt,claim,operationId)
        if (outcome?.state==='refused') return {...occurrenceOf(claim)!,refused:true as const}
        if (outcome?.state==='accepted') return occurrenceOf(confirm(scheduleId,occurrenceAt,claim,outcome.accepted))
      })
    },
    async reconcileOccurrence(scheduleId: string, occurrenceAt: number, expected?: SubmittedThread) {
      const claim = submittedClaim(scheduleId, occurrenceAt, expected?.inputKey)
      const operationId = moteScheduleInputOperationId(scheduleId, occurrenceAt)
      if (expected && !matchesSubmission(claim,expected,operationId)) return inspectDetached(expected,operationId)
      if (!claim || claim.accepted) return occurrenceOf(claim)
      const receipt = await client().inspectAgentInput({ key: key(claim, operationId) })
      const outcome = deliveryOf(receipt, claim, operationId)
      if (outcome?.state === 'refused') return { ...occurrenceOf(claim)!, refused:true as const }
      if (!receipt && claim.submission && !expected) {
        const released = releaseStaleSubmission(scheduleId, occurrenceAt, claim)
        return occurrenceOf(released)
      }
      return occurrenceOf(outcome?.state === 'accepted' ? confirm(scheduleId, occurrenceAt, claim, outcome.accepted) : claim)
    },
    async dispatch(preparation: InputPreparation, ...args: DispatchArguments
    ): Promise<Omit<MoteWorkPublication, 'operationId' | 'occurrenceAt'> | { advance: 'unprepared' | 'retired' }> {
      const [work, body, tick, assertCurrent, report, expectedPath, authorizeNewInput, originalSessionId, agentId, verifySession, beforeSubmit] = args
      let recipient: Awaited<ReturnType<typeof currentRecipient>> | undefined
      const scheduledAgent = work.kind === 'workspace' ? agentId : undefined
      const explicit = work.kind === 'internal' ? work.destination : undefined
      if (explicit && !verifySession) return unconfirmed('A private conversation requires its original audience check.')
      const assertDispatchAllowed = async (sessionId?: string) => {
        if (sessionId !== undefined) await verifySession?.(sessionId)
        if (recipient) {
          if (sessionId !== recipient.sessionId) return unconfirmed('The occurrence belongs to the previous recipient.')
          await recipient.confirm()
        }
        await authorizeNewInput?.()
        await assertCurrent()
      }
      const { scheduleId, occurrenceAt, previous } = tick
      const operationId = moteScheduleInputOperationId(scheduleId, occurrenceAt)
      const pinned = tick.threadInput
      const saved = submittedClaim(scheduleId, occurrenceAt, pinned)
      let claim = saved
      const address = conversationKey(work, scheduleId, occurrenceAt)
      if (claim && (claim.threadId ?? claim.conversationId) !== address)
        return unconfirmed('This occurrence belongs to another Thread. Check its original target and input receipt.')
      if (pinned && (!claim || !isDeepStrictEqual(key(claim, operationId), pinned) ||
          (!claim.accepted && claim.submission?.phase !== 'submitted'))) {
        const receipt = await client().inspectAgentInput({ key: pinned })
        const outcome = deliveryOf(receipt, { sessionId: pinned.agentSessionId, run: pinned.expectedRun }, operationId)
        if (outcome?.state === 'refused') throw new AutomaticInputNotDispatchedError('Core confirmed this Thread occurrence was not delivered.')
        if (outcome?.state !== 'accepted') return unconfirmed('The original Thread record is unavailable. Checking only the saved input receipt.')
        return { conversationId: address, messageId: operationId, agentSessionId: pinned.agentSessionId, runId: outcome.accepted.runId }
      }
      if (!claim) {
        if (tick.recheck && tick.checkpoint && pinned === undefined)
          return unconfirmed('Original submission evidence is missing. Restore the original Thread journal to check this occurrence.')
        const continuing = previous?.conversationId === address
        const generation = tick.recheck === 'overdue' || continuing ? thread(address) : undefined
        if (continuing && !generation)
          return unconfirmed('The saved Thread generation is unavailable. Restore its original Host records to continue this arrangement.')
        // A generation without preparation identity cannot exclude an in-flight launch.
        const preparedHere = generation && (generation.preparedOccurrenceAt === undefined ||
          generation.preparedOccurrenceAt === occurrenceAt && (generation.preparedScheduleId === undefined || generation.preparedScheduleId === scheduleId))
        if (tick.recheck === 'overdue' && !preparedHere) {
          await assertDispatchAllowed()
          return { advance: 'unprepared' }
        }
        const original = await resource(work)
        if (original.path !== expectedPath) return unconfirmed('The original schedule execution directory changed. Keep this arrangement and its Thread.')
        await assertDispatchAllowed()
        const identity = agentId ? await client().readAgentIdentity(agentId) : null
        if (agentId && identity?.agentId !== agentId) return unconfirmed('The current Session for the scheduled Agent is unconfirmed.')
        const targetSessionId = identity?.currentSessionId ?? originalSessionId
        const session = await (async () => {
          if (work.kind !== 'internal' || !explicit || explicit.kind === 'thread')
            return prepareThread(work, address, tick, original, assertDispatchAllowed,
              targetSessionId ? { sessionId: targetSessionId, ...(agentId ? { agentId } : {}) } : undefined)
          recipient = await currentRecipient(owners,work.mote,original.moteId,explicit)
          const id = recipient.sessionId
          await assertDispatchAllowed(id)
          const source = await client().inspectAgentCreation(id)
          if (source.kind !== 'agent' || source.agentSessionId !== id || source.workspacePath !== original.path)
            return unconfirmed('The original conversation has no confirmed current Session in this Home.')
          assertScheduleInputEpoch(tick.inputEpoch, source.inputEpoch)
          const restored = await rejoinSession(address,source,()=>assertDispatchAllowed(id))
          if (restored.kind !== 'resumed' && restored.kind !== 'reattachable' || restored.session.agentSessionId !== id)
            return unconfirmed('The original conversation cannot be resumed yet.')
          assertScheduleInputEpoch(source.inputEpoch, restored.session.inputEpoch)
          return restored.session
        })()
        if (session.workspacePath !== original.path) return unconfirmed('The Thread execution directory differs from its original execution resource.')
        assertScheduleInputEpoch(tick.inputEpoch, session.inputEpoch)
        if (agentId && (await client().readAgentIdentity(agentId))?.currentSessionId !== session.agentSessionId)
          return unconfirmed('The Agent changed its current Session before this occurrence was claimed.')
        await assertDispatchAllowed(session.agentSessionId)
        const input: Claim = await (async () => {
          try {
            return write(db => {
              const persistent = work.kind === 'internal' && work.thread !== 'per-occurrence' && (!explicit || explicit.kind === 'thread')
              const predecessor = persistent ? predecessorFor(db, address, session.agentSessionId) : undefined
              const input: Claim = { ...(explicit && explicit.kind !== 'thread'
                ? { conversationId:address } : { threadId:address, ...(persistent ? { persistent: true as const } : {}) }), ...(predecessor ? { predecessor } : {}),
                ...(scheduledAgent ? { preparedAgentId: scheduledAgent } : {}),
                sessionId: session.agentSessionId, run: session.run, ...(tick.inputEpoch === undefined ? {} : { inputEpoch: tick.inputEpoch }),
                recap: { text: body.slice(0, scheduleEventRecapLimit), truncated: body.length > scheduleEventRecapLimit } }
              db.prepare('INSERT INTO inputs(schedule,occurrence,body) VALUES (?,?,?)').run(scheduleId, occurrenceAt, JSON.stringify(input))
              return input
            })
          } catch (error) {
            if (!isConstraint(error)) throw error
            const concurrent = claimAt(scheduleId, occurrenceAt)
            if (!concurrent || (concurrent.threadId ?? concurrent.conversationId) !== address)
              return unconfirmed('The occurrence changed while another Host process was claiming it.')
            return concurrent
          }
        })()
        claim = input
      }
      const reference = { conversationId: address, messageId: operationId, agentSessionId: claim.sessionId }
      if (claim.accepted) return { ...reference, runId: claim.accepted.runId }
      const core = client()
      let receipt = await core.inspectAgentInput({ key: key(claim,operationId) })
      await assertCurrent()
      let sessionId = claim.sessionId
      if (!receipt && tick.recheck && claim.submission?.phase === 'authorizing') {
        const released = releaseStaleSubmission(scheduleId, occurrenceAt, claim)
        if (!released) return unconfirmed('The original Thread preparation changed. Check the original input.')
        claim = released
      }
      if (!receipt && !claim.submission) assertScheduleInputEpoch(tick.inputEpoch, claim.inputEpoch)
      if (!receipt && claim.submission) {
        // The scheduler already retries this key with backoff outside the destination queue.
        if (tick.recheck) return unconfirmed('The original Host reserved this submission. Its Core receipt is unavailable. The same input will be checked again.')
        const ownerExited = processExited(claim.submission.pid)
        receipt = await waitForSubmissionReceipt(claim, operationId) ?? null
        if (!receipt) return unconfirmed(ownerExited
          ? 'The original submission owner exited. Inspect this exact operation before any recovery action.'
          : 'Another Host process owns the original submission. Keep its operation for reconciliation.')
      }
      const assertInputAllowed = async () => {
        if (scheduledAgent) {
          const current = await client().readAgentIdentity(scheduledAgent)
          if (current?.agentId !== scheduledAgent || current.currentSessionId !== sessionId)
            return unconfirmed('The scheduled Agent changed Session. Check the original input before continuing.')
        }
        await assertDispatchAllowed(sessionId)
      }
      // A missing Core receipt alone cannot move a submitted input, including legacy rows.
      // Keep the original key and epoch for a Run change within the same Session.
      const prepared = claim.preparedAgentId ? claim : undefined
      if (saved && scheduledAgent && !receipt) {
        const identity = await client().readAgentIdentity(scheduledAgent)
        if (identity?.agentId !== scheduledAgent)
          return unconfirmed('The current Session for the scheduled Agent is unconfirmed.')
        if (identity.currentSessionId !== sessionId && prepared?.preparedAgentId !== scheduledAgent)
          return unconfirmed('Check the original scheduled input receipt before continuing on another Session.')
        const original = await resource(work)
        if (original.path !== expectedPath) return unconfirmed('The original schedule execution directory changed.')
        if (identity.currentSessionId !== sessionId) {
          sessionId = identity.currentSessionId
          await assertInputAllowed()
          const source = await client().inspectAgentCreation(sessionId)
          if (source.kind !== 'agent' || source.agentSessionId !== sessionId || source.workspacePath !== expectedPath ||
              source.inputEpoch !== claim.inputEpoch) return unconfirmed('The scheduled successor or its input scope is unconfirmed.')
          const restored = await rejoinSession(address, source, assertInputAllowed)
          if (restored.kind !== 'resumed' && restored.kind !== 'reattachable' || restored.session.agentSessionId !== sessionId ||
              restored.session.workspacePath !== expectedPath || restored.session.inputEpoch !== claim.inputEpoch)
            return unconfirmed('The scheduled successor cannot be resumed in the original input scope yet.')
          claim = { ...claim, sessionId, run: restored.session.run }
          reference.agentSessionId = sessionId
          if (await client().inspectAgentInput({ key: key(claim, operationId) }))
            return unconfirmed('Check the existing successor input before changing the original scheduled Session.')
        }
      }
      // Submitted inputs stay bound. Only the original Hook preparer may
      // follow a role change before crossing the durable submission marker.
      if (work.kind === 'internal' && explicit && explicit.kind !== 'thread' && !recipient && (!receipt || receipt.continuation)) {
        if (!beforeSubmit || receipt) return unconfirmed('Check the original input receipt before continuing this conversation.')
        const original = await resource(work)
        if (original.path !== expectedPath) return unconfirmed('The original execution directory changed.')
        recipient = await currentRecipient(owners,work.mote,original.moteId,explicit)
        if (recipient.sessionId!==sessionId) {
          // Only the Hook preparer can reach this branch. No Core receipt
          // exists, and the original batch has never crossed beginSubmission.
          const next = recipient.sessionId
          await assertDispatchAllowed(next)
          const source = await client().inspectAgentCreation(next)
          if (source.kind!=='agent' || source.agentSessionId!==next || source.workspacePath!==expectedPath)
            return unconfirmed('The current private recipient is unconfirmed.')
          assertScheduleInputEpoch(claim.inputEpoch, source.inputEpoch)
          const restored = await rejoinSession(address,source,()=>assertDispatchAllowed(next))
          if (restored.kind!=='resumed' && restored.kind!=='reattachable' ||
              restored.session.agentSessionId !== next || restored.session.workspacePath !== expectedPath)
            return unconfirmed('The new recipient cannot be resumed yet.')
          assertScheduleInputEpoch(claim.inputEpoch, restored.session.inputEpoch)
          await assertDispatchAllowed(next)
          const changed: Claim = { ...claim, sessionId: next, run: restored.session.run }
          if (await core.inspectAgentInput({ key: key(changed, operationId) }))
            return unconfirmed('Check the existing recipient input before changing the original conversation.')
          replacePending(scheduleId, occurrenceAt, claim, changed)
          sessionId = next
          claim = changed
          reference.agentSessionId = next
        }
        await assertDispatchAllowed(sessionId)
      }
      const inputContext = { assertCurrent: assertInputAllowed, scheduledThreadContinuation: true as const }
      let receivingRun = claim.run
      const wake = continuation(receipt, claim, operationId)
      const needsSession = receipt?.control.waiting?.reason === 'session-resume-needed'
      if (!receipt || wake === 'rejoin-wait' || wake === 'resume-session') {
        const source = await client().inspectAgentCreation(claim.sessionId)
        if (source.kind === 'retired-agent' && !receipt) {
          // A predecessor retiring during the receipt read cannot finish its successor's due work.
          if (scheduledAgent) await assertInputAllowed()
          throw new AutomaticInputNotDispatchedError('The original Thread Agent retired before Core saved this input.')
        }
        if (source.kind !== 'agent' || source.agentSessionId !== claim.sessionId || source.workspacePath !== expectedPath)
          return unconfirmed('The original Thread recipient is unconfirmed before submission.')
        assertScheduleInputEpoch(claim.inputEpoch, source.inputEpoch)
        if (source.run.runId !== claim.run.runId || needsSession) {
          await assertInputAllowed()
          const recovered = await rejoinSession(address, source, assertInputAllowed)
          if (recovered.kind !== 'resumed' && recovered.kind !== 'reattachable')
            return unconfirmed(`The original Thread Session recovery is ${'reason' in recovered ? recovered.reason : recovered.kind}; the original input is retained.`)
          if (!receipt) {
            if (recovered.session.agentSessionId !== sessionId || recovered.session.workspacePath !== expectedPath)
              return unconfirmed('The original Thread recipient changed during recovery.')
            assertScheduleInputEpoch(claim.inputEpoch, recovered.session.inputEpoch)
            receivingRun = recovered.session.run
          }
        }
      }
      if (receipt && wake && wake !== 'resume-session') {
        await assertInputAllowed()
        receipt = await client().rejoinAgentInputWaiting({ ref: receipt.ref, scope: 'wake-only' }, inputContext)
      } else if (!receipt) {
        preparation.bind(sessionId, receivingRun)
        const note = explicit && explicit.kind !== 'thread'
          ? renderAmuxProtocol('schedule-input', 'conversation-event')
          : report
          ? renderAmuxProtocol('schedule-input', 'mote-thread-report', { schedule: scheduleId, occurrence: String(occurrenceAt), operation: operationId, thread: address })
          : renderAmuxProtocol('schedule-input', 'mote-thread', { thread: address })
        const prior = claim.predecessor ?? (work.thread !== 'shared' && previous?.conversationId === address && previous.agentSessionId &&
          previous.agentSessionId !== claim.sessionId ? { session: previous.agentSessionId, operation: previous.messageId } : undefined)
        const predecessor = prior && renderAmuxProtocol('schedule-input', 'mote-thread-predecessor', prior)
        await assertInputAllowed()
        preparation.signal.throwIfAborted()
        if (prepared) {
          if (prepared.preparedAgentId !== scheduledAgent) return unconfirmed('The scheduled Agent binding changed.')
          if (prepared !== claim) replacePending(scheduleId, occurrenceAt, prepared, claim)
        }
        const reserved = reserveSubmission(scheduleId, occurrenceAt, claim)
        if (!reserved) return unconfirmed('The original input changed before submission. Keep it for reconciliation.')
        claim = reserved
        if (!claim.submission || claim.submission.owner !== ownerId) {
          const ownerExited = claim.submission ? processExited(claim.submission.pid) : false
          receipt = await waitForSubmissionReceipt(claim, operationId) ?? null
          if (!receipt) return unconfirmed(ownerExited
            ? 'The original submission owner exited. Inspect this exact operation before any recovery action.'
            : 'Another Host process owns the original submission. Keep its operation for reconciliation.')
        } else {
          try {
            if (tick.checkpoint) await tick.checkpoint(key(claim, operationId), 'reserve')
            preparation.signal.throwIfAborted()
            preparation.release()
            await beforeSubmit?.({ ...(claim.threadId ? {threadId:claim.threadId} : {}), inputKey: key(claim, operationId) })
          } catch (error) {
            if (clearSubmission(scheduleId, occurrenceAt, claim) && tick.checkpoint)
              await tick.checkpoint(key(claim, operationId), 'release')
            throw error
          }
          const submissionStart: SubmissionStart = markSubmissionStarted(scheduleId, occurrenceAt, claim)
          if (submissionStart.state !== 'started')
            return unconfirmed('The original input changed before Core submission. Keep it for reconciliation.')
          claim = submissionStart.claim
          try {
            const submitted = await client().submitAgentPrompt({ agentSessionId: claim.sessionId, expectedRun: claim.run,
              operationId, prompt: body, agentMuxNote: formatAmuxTriggerNote('calendar', [note, predecessor].filter(Boolean).join('\n\n')), authorHuman: false, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate',
              ...(claim.inputEpoch === undefined ? {} : { inputEpoch: claim.inputEpoch }) }, inputContext)
            receipt = submitted && 'control' in submitted ? submitted : await client().inspectAgentInput({ key:key(claim,operationId) })
          } catch (error) {
            try {
              await client().inspectAgentInput({ key:key(claim,operationId) })
            } catch {}
            throw error
          }
        }
      }
      const outcome = deliveryOf(receipt, claim, operationId)
      if (outcome?.state === 'refused') throw new AutomaticInputNotDispatchedError('Core confirmed this Thread occurrence was not delivered.')
      if (outcome?.state !== 'accepted') {
        const exact = outcome?.receipt
        if (tick.recheck === 'overdue' && exact && claim === saved && claim.threadId && claim.submission?.phase === 'submitted') {
          const runId = await retiredDeliveryRun(core, exact, claim, operationId, expectedPath)
          if (runId && (!claim.retainedRunId || claim.retainedRunId === runId)) {
            await assertDispatchAllowed(sessionId)
            // Persist the history pointer before the scheduler may move its cursor.
            if (!claim.retainedRunId) replacePending(scheduleId, occurrenceAt, claim, { ...claim, retainedRunId: runId })
            return { advance: 'retired' }
          }
        }
        const waiting = exact?.control.waiting
        const initialization = waiting && 'initialization' in waiting ? waiting.initialization : undefined
        const reason = !exact ? 'The exact durable Core receipt is unavailable.'
          : waiting ? `Core: ${waiting.reason}${initialization ? ' (' + initialization.reason + ')' : ''}. Wake: ${waiting.wake}.`
          : `Core: ${exact.control.state}, ${exact.status}, ${exact.observation}.`
        return unconfirmed('The original Thread input has not been confirmed. Its exact occurrence and Run are retained for reconciliation.' +
          ' ' + reason)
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
        `SELECT occurrence,body FROM inputs WHERE schedule=? AND occurrence>=? AND occurrence<?
          AND (accepted=1 OR json_extract(body,'$.retainedRunId') IS NOT NULL) ORDER BY occurrence DESC LIMIT ?`
      ).all(scheduleId, from, cursor, limit + 1)) ?? []
      const result: ScheduleHistoryReading = { coverage: latest && !claimAt(scheduleId, latest.occurrenceAt)?.accepted ? 'unconfirmed' : 'recorded-inputs', entries: [],
        nextCursor: rows.length > limit ? cursorPrefix + rows[limit - 1]!.occurrence : null }
      const grouped = query.bucketStarts && createScheduleHistoryBuckets(query.bucketStarts, to)
      for (const row of rows.slice(0, limit)) {
        signal?.throwIfAborted()
        const claim = decode<Claim>(row)!
        const occurrenceAt = Number(row.occurrence)
        const operationId = moteScheduleInputOperationId(scheduleId, occurrenceAt)
        const runId = claim.accepted?.runId ?? claim.retainedRunId!
        let delivery: ScheduleHistoryEntry['delivery'] = claim.accepted?.delivery ?? 'unconfirmed'
        let nativeResult: ScheduleHistoryEntry['nativeResult'] = { state: 'unknown' }
        try {
          const facts = await inputFacts(claim, operationId)
          if (facts) {
            nativeResult = facts.nativeResult
            if (!claim.accepted) delivery = facts.delivery
          } else result.coverage = 'unconfirmed'
        } catch {
          result.coverage = 'unconfirmed'
        }
        signal?.throwIfAborted()
        if (grouped) grouped.add(occurrenceAt, delivery, nativeResult.state, claim.recap.text)
        else result.entries.push({ occurrenceAt, operationId, agentSessionId: claim.sessionId,
          ...(claim.threadId ? {threadId:claim.threadId} : {}), runId, delivery, nativeResult, recap: claim.recap })
      }
      if (grouped) result.buckets = grouped.finish()
      return result
    }
  }

  type Dispatch = (...args: DispatchArguments) => ReturnType<typeof owner.dispatch>
  async function prepare<T>(run: (dispatch: Dispatch) => Promise<T>) {
    const preparation = preparations.begin()
    try { return await run((...args) => owner.dispatch(preparation, ...args)) }
    finally { preparation.release() }
  }
  return {
    ...owner, yieldToInput: preparations.yieldToInput,
    isDispatching(work: InternalScheduleThread, scheduleId: string, occurrenceAt: number) {
      return pending.has(conversationKey(work, scheduleId, occurrenceAt))
    },
    // Submission can return before Core writes to the Runtime. Leave the next
    // batch open while that exact input still has a live delivery observer.
    async waitingForInput(work:MoteAutomationWork,scheduleId:string,at:number) {
      const address = conversationKey(work,scheduleId,at)
      const row = read(db=>db.prepare(`SELECT schedule,occurrence,body FROM inputs WHERE accepted=0 AND
        coalesce(json_extract(body,'$.threadId'),json_extract(body,'$.conversationId'))=? ORDER BY rowid DESC LIMIT 1`).get(address))
      if (!row || (row.schedule===scheduleId && row.occurrence===at)) return false
      const claim = decode<Claim>(row)!
      const operation = moteScheduleInputOperationId(String(row.schedule),Number(row.occurrence))
      const receipt = await client().inspectAgentInput({key:key(claim,operation)})
      return receipt?.persistence==='confirmed' && (receipt.status==='waiting' && receipt.observation==='owned' ||
        receipt.status==='unknown' && client().isObservingAgentInput?.(receipt.ref)===true)
    },
    withPreparation(work:MoteAutomationWork,scheduleId:string,at:number,run:(dispatch:Dispatch)=>Promise<void>) {
      return serialize(conversationKey(work,scheduleId,at),()=>prepare(run))
    },
    async dispatch(...args: DispatchArguments) {
      const [work, , tick] = args
      // Schedule and Hook checks have separate lifetimes. Serialize from lookup through
      // receipt at their common destination, rechecking every caller after queueing.
      const id = conversationKey(work, tick.scheduleId, tick.occurrenceAt)
      return serialize(id, () => tick.preparation ? owner.dispatch(tick.preparation, ...args) : prepare(dispatch => dispatch(...args)))
    }
  }
}

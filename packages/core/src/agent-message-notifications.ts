import { mintObjectId } from './object-id.js'
import { observeMessageJournal } from './agent-message-observer.js'
import { agentPromptCondition, type AgentPromptInputKey } from './agent-prompt-condition.js'
import { agentTurnCompletionIdentity, sameRun } from './agent-session-identity.js'
import type { DurableAgentMuxMessageQueue } from './agent-global-message-queue.js'
import type { AgentMuxAutomaticNotification, AgentMuxMessageIdleBoundary, AgentMuxMessageNotification } from './agent-message-notification.js'
import type { AgentProvider } from './agent-provider.js'
import type { AutomaticInputOpportunity } from './mote/input-owner.js'
import type { AgentNativeHookSpecification } from './hook-normalizer.js'
import type { AgentMuxAgentSession } from './types.js'
import { sessionSemanticResumeSourceRuns } from './agent-session-resume-sources.js'
import { AgentMuxError } from './errors.js'

type Dependencies = {
  queue: DurableAgentMuxMessageQueue
  connected(): boolean
  read(agentSessionId: string): Promise<AutomaticInputOpportunity | null>
  submit(notification: AgentMuxMessageNotification, retrying: boolean): Promise<void | 'unclaimed-native-observation'>
  inputAbsent(key: AgentPromptInputKey): Promise<boolean>
  unavailable(agentSessionId: string | undefined, error: unknown, run?: AgentMuxAgentSession['run']): void
  /** Answer the exact original turn-end callback once with this Provider output. */
  answerTurnEnd?(callback: TurnEndCallback, output: Readonly<Record<string, unknown>>): Promise<'written' | 'unknown' | 'closed'>
  /** Release the exact original turn-end callback without a decision; the native turn ends unchanged. */
  abstainTurnEnd?(callback: TurnEndCallback): void
}

type TurnEndDecision = NonNullable<AgentNativeHookSpecification['turnEndDecision']>

/** Which automatic path a recipient's Provider actually contributes; the one owner of this fact. */
export function automaticNotification(provider: Pick<AgentProvider, 'prepareNativeInput' | 'hook' | 'catalog'>): AgentMuxAutomaticNotification {
  return provider.prepareNativeInput && provider.catalog.capabilities.nativeConversationInput?.idleQueue !== false
    ? 'idle-queue' : provider.hook.turnEndDecision ? 'turn-end' : 'none'
}

export function messageIdleBoundary(opportunity: Extract<AutomaticInputOpportunity, { automatic: 'idle-queue' }>): AgentMuxMessageIdleBoundary | undefined {
  const { session, inputByte, nativeIdle } = opportunity
  if (inputByte === null) return
  const completionId = agentTurnCompletionIdentity(session)
  if (completionId) return { completionId, inputByte }
  if (nativeIdle?.state === 'idle') return { nativeEvidence: { sourceId: nativeIdle.sourceId, id: nativeIdle.id }, inputByte }
}

/** One authenticated native turn-end callback of an exact Run's main session. */
export type TurnEndCallback = { session: AgentMuxAgentSession; nativeTurnId: string; hookReceiptId: string; decision: TurnEndDecision }

// One temporary observation window per exact idle source. Journal and status events
// still serve new work after this short burst has been exhausted.
const NATIVE_PREPARATION_RETRY_DELAYS_MS = [250, 1_000, 4_000] as const
type PreparationRetry = { fence: string; runId: string; next: number; timer?: NodeJS.Timeout }
type DrainWake = { changed?: true; checkPending?: true; retry?: PreparationRetry }

/** Event-driven wakeups over the original journal, never an input or message owner. */
export class AgentMuxMessageNotifications {
  private readonly recipients = new Set<string>()
  private readonly drains = new Map<string, { pending: Promise<void>; wake?: DrainWake }>()
  private readonly preparationRetries = new Map<string, PreparationRetry>()
  private readonly attempted = new Map<string, { fence: string; position: number; notificationId: string; checkRelease?: boolean }>()
  /** Native turns whose first stop this owner has already decided; one notice per native turn. */
  private readonly turnEnds = new Map<string, string>()
  private readonly unconfirmedSources = new Map<string, string>()
  private readonly unavailableReads = new Map<string, string>()
  private observation: ReturnType<typeof observeMessageJournal> | undefined
  private disposed = false
  private observationGeneration = 0

  constructor(private readonly deps: Dependencies) {}

  private observe() {
    this.observation ??= observeMessageJournal(this.deps.queue, event => {
      if (this.disposed) return
      if (event.type === 'agent-message-changed') {
        if (event.recordKind === 'message' || event.recordKind === 'message-peer-inbox') this.saved(event.recipientSessionId)
        else if (event.recordKind === 'a2a-reference-settled') this.referencesChanged(event.recipientSessionId)
        // The receipt can release the watcher when all references are covered.
        // Observing our own receipt cannot create a new idle opportunity.
        else if (event.recordKind === 'a2a-notification-result') this.wake(event.recipientSessionId, { checkPending: true })
      } else if (event.state === 'unavailable') this.deps.unavailable(undefined, new Error(event.message))
    })
  }

  async restore(): Promise<void> {
    if (this.disposed) return
    this.observe()
    this.observationGeneration++
    this.attempted.clear()
    this.unconfirmedSources.clear()
    for (const id of this.preparationRetries.keys()) this.clearRetry(id)
    try {
      for (const id of await this.deps.queue.pendingNotificationRecipients()) this.saved(id)
    } catch (error) { this.deps.unavailable(undefined, error) }
  }

  saved(agentSessionId: string): void {
    if (this.disposed) return
    this.observe()
    this.recipients.add(agentSessionId)
    this.changed(agentSessionId)
  }

  /** Only the release of our exact unclaimed batch can reopen the same opportunity. */
  referencesChanged(agentSessionId: string): void {
    const previous = this.attempted.get(agentSessionId)
    if (previous) previous.checkRelease = true
    this.changed(agentSessionId)
  }

  changed(agentSessionId: string): void { this.wake(agentSessionId, { changed: true }) }

  private clearRetry(agentSessionId: string): void {
    clearTimeout(this.preparationRetries.get(agentSessionId)?.timer)
    this.preparationRetries.delete(agentSessionId)
  }

  private reportUnavailableRead(agentSessionId: string, error: unknown, run: AgentMuxAgentSession['run']): void {
    // This identity merges only observations. It never grants input or settles a claim.
    const failure = JSON.stringify([run.runId, error instanceof AgentMuxError ? error.code : null,
      error instanceof Error ? error.message : String(error)])
    if (this.unavailableReads.get(agentSessionId) !== failure) {
      this.unavailableReads.set(agentSessionId, failure)
      this.deps.unavailable(agentSessionId, error, run)
    }
  }

  private scheduleRetry(agentSessionId: string, retry: PreparationRetry): void {
    const delay = NATIVE_PREPARATION_RETRY_DELAYS_MS[retry.next]
    if (delay === undefined || this.disposed || !this.deps.connected()) return
    retry.next++
    retry.timer = setTimeout(() => {
      if (this.preparationRetries.get(agentSessionId) !== retry) return
      if (!this.deps.connected()) { this.clearRetry(agentSessionId); return }
      this.wake(agentSessionId, { retry })
    }, delay)
    retry.timer.unref()
  }

  private wake(agentSessionId: string, wake: DrainWake): void {
    if (this.disposed || !this.recipients.has(agentSessionId) || !this.deps.connected()) return
    const existing = this.drains.get(agentSessionId)
    if (existing) { existing.wake = { ...existing.wake, ...wake }; return }
    const entry = { pending: Promise.resolve(), wake } as { pending: Promise<void>; wake?: DrainWake }
    this.drains.set(agentSessionId, entry)
    entry.pending = (async () => {
      try {
        while (entry.wake && !this.disposed && this.deps.connected()) {
          const wake = entry.wake
          delete entry.wake
          // A save can queue a new wake during a failed observation. Give it
          // its own eligibility check without replaying the failed wake.
          try { await this.drain(agentSessionId, wake) }
          catch (error) {
            this.clearRetry(agentSessionId)
            this.deps.unavailable(agentSessionId, error)
          }
        }
      } finally { if (this.drains.get(agentSessionId) === entry) this.drains.delete(agentSessionId) }
    })()
  }

  private async drain(agentSessionId: string, wake: DrainWake): Promise<void> {
    const generation = this.observationGeneration
    const observing = () => !this.disposed && generation === this.observationGeneration && this.deps.connected()
    const retry = this.preparationRetries.get(agentSessionId)
    const retryDue = retry !== undefined && wake.retry === retry
    if (!wake.changed && !retryDue && !wake.checkPending) return
    if (retryDue) delete retry.timer
    const pending = await this.deps.queue.hasPendingNotification(agentSessionId)
    if (!observing()) return
    if (!pending) { this.forgetRecipient(agentSessionId); return }
    if (!wake.changed && !retryDue) return
    let current: AutomaticInputOpportunity | null
    try { current = await this.deps.read(agentSessionId) }
    catch (error) {
      if (!observing()) return
      if (!retry || this.preparationRetries.get(agentSessionId) !== retry) throw error
      // The read failed before any claim. A due check can follow one already
      // queued change, but repeated changes cannot renew the same retry.
      this.reportUnavailableRead(agentSessionId, error, { runId: retry.runId })
      if (retryDue) {
        const queued = this.drains.get(agentSessionId)?.wake
        if (!wake.changed && queued?.changed) queued.retry = retry
        else this.scheduleRetry(agentSessionId, retry)
      }
      return
    }
    if (!observing() || (!wake.changed && this.preparationRetries.get(agentSessionId) !== retry)) return
    // A turn-end path is carried by its own callback, and a recipient without a path waits for an
    // explicit notification. Both are known capabilities of a healthy Agent, not failed observations.
    if (!current || current.automatic !== 'idle-queue') { this.clearRetry(agentSessionId); return }
    const { session } = current
    if (retry && retry.runId !== session.run.runId) {
      this.clearRetry(agentSessionId)
      if (!wake.changed) return
    }
    if ('unavailable' in current) {
      this.reportUnavailableRead(agentSessionId, current.unavailable, session.run)
      if (retryDue && retry.runId === session.run.runId) this.scheduleRetry(agentSessionId, retry)
      return
    }
    this.unavailableReads.delete(agentSessionId)
    // A completion or exact initial idle selects an opportunity. The Input owner and Provider must
    // still confirm this exact source and idle-only admission before any input.
    const idle = messageIdleBoundary(current)
    if (!idle) { this.clearRetry(agentSessionId); return }
    const condition = agentPromptCondition(session)
    const sourceRuns = sessionSemanticResumeSourceRuns(session)
    const fence = JSON.stringify([condition.expectedRun, idle, sourceRuns, session.inputEpoch, session.providerId, session.nativeHandle, current.processId, current.nativeActorId])
    const sameRetry = retry?.fence === fence ? retry : undefined
    if (retry && !sameRetry) this.clearRetry(agentSessionId)
    if ((!wake.changed && !sameRetry) || sameRetry?.timer) return
    const position = await this.deps.queue.pendingNotificationPosition(agentSessionId, sourceRuns,session.inputEpoch)
    // Failure to explain excluded historical references is a weak observation dependency:
    // publish its service window, then continue this writer's independently qualified work.
    try {
      const excluded = await this.deps.queue.excludedNotificationPosition(agentSessionId, sourceRuns,session.inputEpoch)
      if (!excluded) this.unconfirmedSources.delete(agentSessionId)
      else {
        const gap = JSON.stringify([session.run.runId, sourceRuns, excluded])
        if (this.unconfirmedSources.get(agentSessionId) !== gap) {
          this.unconfirmedSources.set(agentSessionId, gap)
          this.deps.unavailable(agentSessionId, new Error('A retained Inbox reference belongs to a historical Run or storage cut whose input qualification for this writer is unconfirmed. Read the original Inbox or explicitly notify its MID; no original input was replayed.'), session.run)
        }
      }
    } catch (error) {
      const gap = JSON.stringify([session.run.runId, sourceRuns, 'unavailable'])
      if (this.unconfirmedSources.get(agentSessionId) !== gap) {
        this.unconfirmedSources.set(agentSessionId, gap); this.deps.unavailable(agentSessionId, error, session.run)
      }
    }
    // Our own rejected claim changes the predecessor, not the idle opportunity.
    if (!observing()) return
    const previous = this.attempted.get(agentSessionId)
    if (!retryDue && previous?.fence === fence && position <= previous.position) {
      if (!previous.checkRelease) return
      // Consume this wake before yielding so a later settlement can request its own check.
      previous.checkRelease = false
      const released = await this.deps.queue.releasedForReselection(previous.notificationId)
        .catch(error => { previous.checkRelease = true; throw error })
      if (!released || !observing()) return
    }
    const notificationId = `a2a-notice-${mintObjectId()}`
    const attempt = { fence, position, notificationId }
    this.attempted.set(agentSessionId, attempt)
    const notice = await this.deps.queue.prepareNotification({ agentSessionId,
      notificationId, condition, idle, sourceRuns,
      originalInputAbsent: () => this.deps.inputAbsent({ kind: 'prompt', agentSessionId, expectedRun: condition.expectedRun, submissionId: notificationId }) })
    if (!observing()) {
      if (notice) await this.deps.queue.retireNotificationBeforeInput(notice.notificationId, () => this.deps.inputAbsent(notice.key),
        'The notification owner stopped observing this Run before submitting the original input.')
      return
    }
    if (notice) attempt.notificationId = notice.notificationId
    const result = notice && await this.deps.submit(notice, sameRetry !== undefined)
    if (!observing()) return
    if (result === 'unclaimed-native-observation') {
      const retry = sameRetry ?? { fence, runId: session.run.runId, next: 0 }
      this.preparationRetries.set(agentSessionId, retry)
      this.scheduleRetry(agentSessionId, retry)
    } else this.clearRetry(agentSessionId)
    if (!await this.deps.queue.hasPendingNotification(agentSessionId) && observing()) this.forgetRecipient(agentSessionId)
  }

  private forgetRecipient(agentSessionId: string): void {
    // A new Inbox event can arrive after the empty snapshot, while this drain is yielding.
    // Its queued wake still needs to receive any subsequent preparation retry.
    if (!this.drains.get(agentSessionId)?.wake?.changed) this.recipients.delete(agentSessionId)
    this.attempted.delete(agentSessionId)
    this.unconfirmedSources.delete(agentSessionId)
    this.unavailableReads.delete(agentSessionId)
    this.clearRetry(agentSessionId)
  }

  /**
   * Adopt one authenticated turn-end callback, or return false so ingress releases it at once and
   * the native turn ends unchanged. Only the exact Run's main native session, on the first stop of
   * one native turn, carries a notice; the decision itself runs outside the Hook lane.
   */
  adoptTurnEnd(input: { session: AgentMuxAgentSession; receipt: AgentMuxAgentSession['hookReceipt']; receiptId: string
    decision: TurnEndDecision; payload: Readonly<Record<string, unknown>> }): boolean {
    const { session, receipt, receiptId, decision } = input, handle = session.nativeHandle
    if (this.disposed || receipt?.id !== receiptId || !sameRun(receipt.run, session.run) || receipt.subject?.kind !== 'main' ||
        handle?.kind !== 'provider' || receipt.subject.nativeSessionId !== handle.sessionId) return false
    const turn = decision.readTurn(input.payload)
    if (!turn?.firstStop) return false
    void this.decideTurnEnd({ session, nativeTurnId: turn.nativeTurnId, hookReceiptId: receiptId, decision })
      .catch(error => this.deps.unavailable(session.agentSessionId, error, session.run))
    return true
  }

  /**
   * Decide one genuinely completing native turn's stop. A notice is prepared only for new
   * pending references of this exact Run, then handed to the original callback; its outcome is
   * the callback's own write receipt. Every other path releases the callback at once, so the
   * native turn ends unchanged without waiting for its Hook deadline.
   */
  private async decideTurnEnd(callback: TurnEndCallback): Promise<void> {
    const { session, nativeTurnId, hookReceiptId } = callback, agentSessionId = session.agentSessionId
    let notice: AgentMuxMessageNotification | null = null
    try {
      const turn = JSON.stringify([session.run.runId, nativeTurnId])
      if (this.disposed || !this.deps.answerTurnEnd || this.turnEnds.get(agentSessionId) === turn) return
      this.turnEnds.set(agentSessionId, turn)
      notice = await this.deps.queue.prepareNotification({ agentSessionId, notificationId: `a2a-notice-${mintObjectId()}`,
        condition: agentPromptCondition(session), turnEnd: { nativeTurnId, hookReceiptId },
        sourceRuns: sessionSemanticResumeSourceRuns(session) })
    } catch (error) { this.deps.unavailable(agentSessionId, error, session.run) }
    finally { if (!notice) this.deps.abstainTurnEnd?.(callback) }
    if (!notice) return
    let response: Promise<'written' | 'unknown' | 'closed'> | undefined
    try {
      const selected = notice
      const output = callback.decision.output(selected.wire, selected.notificationId)
      const started = await this.deps.queue.startTurnEndNotification(selected.notificationId, () => {
        response = this.deps.answerTurnEnd!(callback, output).catch(() => 'unknown')
      })
      if (!started) { this.deps.abstainTurnEnd?.(callback); return }
    } catch (error) {
      if (!response) {
        this.deps.abstainTurnEnd?.(callback)
        this.deps.unavailable(agentSessionId, error, session.run)
        return
      }
    }
    const written = await response
    try {
      // Written is the original connection's complete response, the same strength as an accepted
      // input byte; it never claims that the model read the notice. A native queue reports its own
      // admission later, so a written answer there stays pending until that report or stays unknown.
      if (written === 'written' && callback.decision.admission) return
      const target = { agentSessionId, runId: session.run.runId }
      if (written === 'written') await this.deps.queue.recordTurnEndNotificationResult(notice.notificationId, target, 'submitted')
      else if (written === 'closed') await this.deps.queue.recordTurnEndNotificationResult(notice.notificationId, target, 'not-applied',
        'The original turn-end callback closed before this notice was written. The Inbox is retained for the next turn end or an explicit notification.')
      else await this.deps.queue.recordTurnEndNotificationResult(notice.notificationId, target, 'unconfirmed',
        'The original turn-end response delivery is unknown. Its notice is retained and will not be resent.')
    } catch (error) { this.deps.unavailable(agentSessionId, error, session.run) }
  }

  /**
   * The native queue's own report for a notice this owner handed to it at a turn end. Only the
   * exact Run's main native session may resolve an unfinished turn-end notice of that Run.
   * A drop is a confirmed whole refusal and releases the original references.
   */
  async admitTurnEnd(input: { session: AgentMuxAgentSession; receipt: AgentMuxAgentSession['hookReceipt']; receiptId: string
    decision: TurnEndDecision; payload: Readonly<Record<string, unknown>> }): Promise<void> {
    const { session, receipt, receiptId, decision } = input, handle = session.nativeHandle
    if (this.disposed || !decision.admission || receipt?.id !== receiptId || !sameRun(receipt.run, session.run) || receipt.subject?.kind !== 'main' ||
        handle?.kind !== 'provider' || receipt.subject.nativeSessionId !== handle.sessionId) return
    const report = decision.admission.read(input.payload)
    if (!report) return
    const target = { agentSessionId: session.agentSessionId, runId: session.run.runId }
    if (report.admitted) await this.deps.queue.recordTurnEndNotificationResult(report.notificationId, target, 'submitted')
    else if (await this.deps.queue.recordTurnEndNotificationResult(report.notificationId, target, 'not-applied',
      `The native idle queue dropped this notice (${report.reason}). The Inbox is retained for the next turn end or an explicit notification.`))
      this.changed(session.agentSessionId)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.observation?.dispose()
    for (const id of this.preparationRetries.keys()) this.clearRetry(id)
    await Promise.allSettled([...this.drains.values()].map(value => value.pending))
    this.drains.clear(); this.recipients.clear(); this.attempted.clear(); this.unconfirmedSources.clear(); this.unavailableReads.clear(); this.preparationRetries.clear()
  }
}

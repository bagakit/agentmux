import { AgentMuxError, mintObjectId } from '@agentmux/core'
import { parseConnectionObservation, parseConnectionReceiverObservation, type ConnectionConfig, type ConnectionObservation, type ConnectionRecord, type ConnectionReceiverObservation, type ConnectionReceiverRecoverInput, type ConnectionReceiverRecoveryOperation } from '@agentmux/core/connections'
import type { ConnectionHost } from './connection-host.js'
import { credentialLookupFailure } from './credential-observation.js'
import { isIngressAuthorityRefusal, type DurableIngressHost } from './durable-ingress.js'
import type { ChannelStoragePort } from './channel-storage.js'
import type { ChannelMetadataSubject } from '@agentmux/core/connections'

/** Private transport proof is owned by the registered adapter, never accepted through public RPC. */
export type ConnectionTransportEvent = { raw: string; transportProof?: unknown }
/** A native wake-up hint only. Content and access stay with the original reader. */
export type ConversationActivity = { scope: string; channelId: string }
export type ConnectionReceiverEnd = { automatic: boolean; reason: NonNullable<ConnectionReceiverObservation['reason']>; retryAt?: number }
export type ConnectionReceiverStages = Pick<ConnectionObservation, 'authentication' | 'transport'>
export type ConnectionIngressReceiver = {
  close(): void
  observation(): ConnectionObservation
  /** Ends only when this SDK consumer cannot continue by itself; active SDK retry is not closure. */
  closed: AbortSignal
  lifecycle(): Omit<ConnectionReceiverObservation, 'ref'>
}
export interface ConnectionIngressTransport {
  start(input: {
    config: ConnectionConfig
    credential: string
    signal: AbortSignal
    observeStages?(stages: ConnectionReceiverStages): void
    storage(): ChannelStoragePort
    metadataChanged?(subject: ChannelMetadataSubject): void
    activity?(value: ConversationActivity): void
    invited?(invitation: import('./meeting.js').MeetingInvitation): void
    questionForm?(input: import('./durable-ingress.js').ConnectionQuestionFormInput): import('./durable-ingress.js').ConnectionQuestionForm | null
    receive(input: ConnectionTransportEvent, acknowledge: () => void | Promise<void>): ReturnType<DurableIngressHost['receive']>
  }): Promise<ConnectionIngressReceiver>
}
type Lane = { record: ConnectionRecord; abort: AbortController; ref: string; receiver?: ConnectionIngressReceiver; opening: boolean; startup?: ConnectionReceiverStages; recoveryFailed?: boolean; pending?: boolean; passHasWork?: boolean; unresolved: Map<string, 'failed' | 'blocked'>; authorizationBlocked: number; rechecks?: Iterator<string>; after?: string }
type ReceiverObservation = Pick<ConnectionObservation, 'authentication' | 'transport' | 'intake' | 'recovery'> & { receiver?: ConnectionReceiverObservation }
function terminalReceipt(receiver: ConnectionIngressReceiver): ConnectionReceiverEnd | undefined {
  return receiver.closed.aborted ? receiver.closed.reason as ConnectionReceiverEnd : undefined
}

// A failed cleanup cannot invalidate a terminal signal or strand another connection.
function closeReceiver(receiver: ConnectionIngressReceiver): void {
  try { receiver.close() } catch { /* The SDK has no authority over the hosting process. */ }
}

const RECOVERY_BATCH = 25
const notTested = { state: 'unknown', reason: 'not-tested' } as const
const notStarted = { state: 'unknown', reason: 'not-started' } as const
const failedStartup = (reason: NonNullable<ConnectionObservation['transport']['reason']>): ConnectionReceiverStages => ({
  authentication: reason === 'check-failed' || reason === 'adapter-unavailable' ? notTested : { state: 'unavailable', reason },
  transport: { state: 'unavailable', reason }
})

/** Own only registered transport lifetimes. Durable intake and original Core queues retain their facts. */
export class ConnectionReceivers {
  private readonly lanes = new Map<string, Lane>()
  private closed = false
  private reading = false
  private dirty = false
  private readonly timer: ReturnType<typeof setInterval>
  constructor(private readonly connections: ConnectionHost, private readonly ingress: DurableIngressHost,
    private readonly activity?: (value: ConversationActivity) => void) {
    connections.receiverObservation = (id, revision) => this.observation(id, revision)
    connections.receiverControl = { prepare: input => this.prepare(input), continue: operation => this.continue(operation) }
    this.timer = setInterval(() => this.refresh(), 5_000); this.timer.unref()
    this.refresh()
  }
  refresh(): void {
    if (this.closed) return
    try {
      if (!this.connections.readService().enabled) {
        for (const lane of this.lanes.values()) this.release(lane)
        this.lanes.clear(); return
      }
    } catch { return } // Policy unknown retains existing lanes; each new admission still reads the original owner.
    this.dirty = true
    if (this.reading) return
    this.reading = true; this.dirty = false
    void this.connections.list().then(({ connections, unconfirmed }) => {
      if (this.closed) return
      const current = new Map(connections.map(record => [record.config.connectionId, record]))
      for (const [id, lane] of this.lanes) if (current.has(id) ? current.get(id)!.revision !== lane.record.revision || !current.get(id)!.config.enabled : !unconfirmed) {
        this.release(lane); this.lanes.delete(id)
      }
      for (const [id, lane] of this.lanes) {
        try { if (!this.connections.automaticTrafficEnabled(lane.record.config.adapterId)) { this.release(lane); this.lanes.delete(id) } }
        catch { /* Unknown policy retains this reader; every new admission checks its original owner. */ }
      }
      for (const record of connections) {
        const adapter = this.connections.registeredAdapter(record.config.adapterId)
        if (!record.config.enabled || !adapter?.ingress || !adapter.transport) continue
        try { if (!this.connections.automaticTrafficEnabled(record.config.adapterId)) continue }
        catch { continue } // No new lane or recovery admission without the original policy.
        let lane = this.lanes.get(record.config.connectionId)
        if (!lane) {
          lane = { record, abort: new AbortController(), ref: mintObjectId(), opening: false, unresolved: new Map(), authorizationBlocked: 0 }
          this.lanes.set(record.config.connectionId, lane)
        }
        try {
          const end = lane.receiver && terminalReceipt(lane.receiver)
          if (end?.automatic === true && (end.retryAt ?? 0) <= Date.now()) this.retire(lane)
          if (!lane.receiver && !lane.opening) void this.start(lane, adapter.transport)
          this.recoverIntake(lane)
        } catch { lane.recoveryFailed = true }
      }
    }).catch(() => { for (const lane of this.lanes.values()) lane.recoveryFailed = true }).finally(() => {
      this.reading = false; if (this.dirty && !this.closed) this.refresh()
    })
  }
  private recoverIntake(lane: Lane): void {
    // Bound intake and failed-observation work separately. Neither cursor is an admission limit.
    const retry = new Set<string>()
    try {
      const page = this.ingress.received(lane.record.config.connectionId, lane.after, RECOVERY_BATCH)
      // An empty tail cannot clear earlier work. Only a new pass from the head
      // can establish that the original work index had no pending entries.
      if (!lane.after) lane.passHasWork = false
      if (page.ingressIds.length || page.recordingIds?.length || page.deferred) lane.passHasWork = true
      if (lane.passHasWork || !page.nextAfterIngressId) lane.pending = !!lane.passHasWork
      if (page.nextAfterIngressId) lane.after = page.nextAfterIngressId
      else delete lane.after
      delete lane.recoveryFailed
      for (const id of page.ingressIds) retry.add(id)
      for (const id of page.recordingIds ?? []) this.ingress.repairRecording(id)
    } catch { lane.recoveryFailed = true }
    // A previously failed original may have been claimed elsewhere. Recheck it without
    // replaying a claimed input; keep an iterator so earlier failures cannot starve later ones.
    const rechecks = lane.rechecks ??= lane.unresolved.keys()
    for (let n = 0; n < RECOVERY_BATCH; n++) {
      const next = rechecks.next()
      if (next.done) { delete lane.rechecks; break }
      if (this.ingress.inputRecoveryDue(next.value)) retry.add(next.value)
    }
    for (const id of retry) this.defer(lane, id)
  }
  private current(lane: Lane): boolean {
    if (this.closed || lane.abort.signal.aborted) return false
    this.connections.assertServiceEnabled(lane.record.config.adapterId)
    const current = this.connections.readConfiguration(lane.record.config.connectionId)
    return current?.config.enabled === true && current.revision === lane.record.revision
  }
  /** Read admission only: the Host journals this exact decision before any physical transition. */
  private prepare(input: ConnectionReceiverRecoverInput): Pick<ConnectionReceiverRecoveryOperation, 'receiverRef' | 'disposition'> {
    const decision = (disposition: ConnectionReceiverRecoveryOperation['disposition'], receiverRef = input.receiverRef) => ({ disposition, receiverRef })
    try {
      const record = this.connections.readConfiguration(input.connectionId)
      if (!record || record.revision !== input.expectedRevision) return decision('not-current')
      if (!record.config.enabled || !this.connections.automaticTrafficEnabled(record.config.adapterId)) return decision('disabled')
      const lane = this.lanes.get(input.connectionId)
      if (this.closed || !lane || lane.record.revision !== input.expectedRevision) return decision('unconfirmed')
      if (input.receiverRef !== null && lane.ref !== input.receiverRef) return decision('not-current')
      // Startup HTTP/credential observation can have no public ref. Null can join,
      // but cannot acquire authority to close or replace an unobserved consumer.
      if (input.receiverRef === null) return decision(lane.opening ? 'joined' : 'unconfirmed', lane.ref)
      if (lane.opening) return decision('joined')
      if (!lane.receiver) return decision('unconfirmed')
      const end = terminalReceipt(lane.receiver)
      if (end) {
        if (end.automatic && (end.retryAt ?? 0) > Date.now()) return decision('joined')
        return decision('scheduled')
      }
      return decision(lane.receiver.lifecycle().state === 'ready' ? 'already-ready' : 'joined')
    } catch { return decision('unconfirmed') } // Observation failure retains the current physical receiver.
  }
  private continue(operation: ConnectionReceiverRecoveryOperation): void {
    if (operation.disposition !== 'scheduled' || operation.receiverRef === null) return
    const lane = this.lanes.get(operation.connectionId)
    if (!lane || lane.ref !== operation.receiverRef || lane.record.revision !== operation.configurationRevision || lane.opening || !lane.receiver?.closed.aborted) return
    try {
      if (!this.current(lane)) return
      const transport = this.connections.registeredAdapter(lane.record.config.adapterId)?.transport
      if (!transport) return
      this.retire(lane)
      // start changes ref synchronously before its first await: concurrent old-ref
      // operations and lost replies can only join the admitted original transition.
      void this.start(lane, transport)
    } catch { /* Unconfirmed policy/observation never closes a healthy receiver. */ }
  }
  private async start(lane: Lane, transport: ConnectionIngressTransport): Promise<void> {
    lane.ref = mintObjectId()
    const ref = lane.ref
    lane.opening = true
    let observed = false
    try {
      let credential: string | null
      try { credential = await this.connections.resolveCredential(lane.record.config.connectionId) }
      catch (error) { lane.startup = failedStartup(credentialLookupFailure(error) ?? 'check-failed'); return }
      if (!credential) { lane.startup = failedStartup('credential-missing'); return }
      if (!this.current(lane)) return
      const activity = this.activity
      const receiver = await transport.start({ config: structuredClone(lane.record.config), credential,
        signal: lane.abort.signal,
        observeStages: stages => {
          if (!lane.opening || lane.abort.signal.aborted || ref !== lane.ref) return
          observed = true; lane.startup = stages
        },
        storage: () => this.connections.channelStorage(lane.record.config),
        ...(activity && { activity: async ({ scope, channelId }: ConversationActivity) => {
          try {
            if (ref === lane.ref && lane.receiver && !lane.receiver.closed.aborted && this.current(lane))
              await activity({ scope, channelId })
          } catch { /* A missing policy observation or unavailable reader drops only this hint. */ }
        } }),
        invited: invitation => {
          if (this.current(lane) && ref === lane.ref) this.connections.meetingInvitations.receive(lane.record.config.connectionId, invitation)
        },
        questionForm: input => this.current(lane) ? this.ingress.questionForm(input) : null,
        metadataChanged: subject => {
          setImmediate(() => {
            try {
              if (!this.current(lane)) return
              void this.connections.metadata.refresh({ connectionId: lane.record.config.connectionId, expectedConnectionRevision: lane.record.revision, subject }).catch(() => {})
            } catch { /* Metadata observations do not change authenticated intake or healthy Agents. */ }
          })
        },
        receive: async (input, acknowledge) => {
          this.connections.assertServiceEnabled(lane.record.config.adapterId)
          if (!this.current(lane)) throw new AgentMuxError('This original connection receiver is no longer current. Existing Agents are retained.', 'INGRESS_CONNECTION_REVISED')
          const accepted = await this.ingress.receive({ connectionId: lane.record.config.connectionId, raw: input.raw,
            ...(input.transportProof === undefined ? {} : { transportProof: input.transportProof }) }, acknowledge)
          // ACK covers durable retention alone. Leave the SDK callback before entering Core or reply observation.
          this.defer(lane, accepted.ingress.ingressId)
          return accepted
        }
      })
      try {
        if (!this.current(lane)) return
        lane.receiver = receiver; delete lane.startup
      } finally {
        if (lane.receiver !== receiver) closeReceiver(receiver)
      }
    } catch (error) {
      // Failure to load the registered leaf precedes any platform authentication.
      if (!lane.abort.signal.aborted && !observed) lane.startup = failedStartup(
        error instanceof AgentMuxError && error.code === 'CONNECTION_ADAPTER_UNAVAILABLE' ? 'adapter-unavailable' : 'check-failed')
    }
    finally { lane.opening = false }
  }
  private defer(lane: Lane, ingressId: string): void {
    setImmediate(() => {
      if (this.closed || lane.abort.signal.aborted) return
      void this.ingress.dispatch(ingressId, lane.abort.signal).then(
        result => {
          if (result.observation === 'unavailable') return
          // A retained claim without its input receipt cannot establish a changed wait.
          if (result.ingress?.state === 'claimed' && result.ingress.kind !== 'action' && !result.inputReceipt) return
          this.dispatchObservation(lane, ingressId)
        },
        error => this.dispatchObservation(lane, ingressId, isIngressAuthorityRefusal(error) ? 'blocked' : 'failed'))
    }).unref()
  }
  // One slot per original across redeliveries. Reading diagnostics never walks
  // a backlog, and only an observation of this same original can clear it.
  private dispatchObservation(lane: Lane, id: string, state?: 'failed' | 'blocked'): void {
    if (lane.abort.signal.aborted) return
    const previous = lane.unresolved.get(id)
    if (previous === state) return
    if (previous === 'blocked') lane.authorizationBlocked--
    if (state === 'blocked') lane.authorizationBlocked++
    if (state) lane.unresolved.set(id, state)
    else lane.unresolved.delete(id)
  }
  observation(connectionId: string, revision: number): ReceiverObservation | null {
    const lane = this.lanes.get(connectionId)
    if (!lane || lane.record.revision !== revision) return null
    const recovery: ConnectionObservation['recovery'] = { scan: lane.recoveryFailed ? 'unavailable' : 'observed',
      dispatchFailed: lane.unresolved.size > lane.authorizationBlocked,
      ...(lane.authorizationBlocked ? { authorizationBlocked: lane.authorizationBlocked } : {}),
      ...(lane.recoveryFailed || lane.pending === undefined ? {} : { pending: lane.pending }) }
    if (!lane.receiver) return { ...(lane.startup ?? { authentication: notTested, transport: notStarted }), intake: notStarted, recovery }
    // SDK probes and the terminal receipt have independent lifetimes.
    const source = lane.receiver
    const failed = { state: 'unknown', reason: 'check-failed' } as const
    let stages: ReceiverObservation = { authentication: notTested, transport: failed, intake: failed }
    try {
      const { authentication, transport, intake } = parseConnectionObservation(source.observation())
      stages = { authentication, transport, intake }
    } catch { /* Retain the independent receiver identity below. */ }
    stages.recovery = recovery
    try {
      const end = terminalReceipt(source)
      if (end) {
        if (stages.transport.state === 'ready') stages.transport = failed
        if (stages.intake.state === 'ready') stages.intake = failed
      }
      stages.receiver = parseConnectionReceiverObservation(end
        ? { ref: lane.ref, state: 'ended', reason: end.reason, nextAttemptAt: end.retryAt }
        : { ...source.lifecycle(), ref: lane.ref })
    } catch { /* An unreadable lifecycle does not erase the channel observations. */ }
    return stages
  }
  private retire(lane: Lane): void {
    if (!lane.receiver) return
    const receiver = lane.receiver
    delete lane.receiver
    closeReceiver(receiver)
  }
  private release(lane: Lane): void {
    lane.abort.abort()
    this.retire(lane)
  }
  close(): void {
    if (this.closed) return
    this.closed = true; clearInterval(this.timer)
    for (const lane of this.lanes.values()) this.release(lane)
    this.lanes.clear(); this.connections.receiverObservation = undefined; this.connections.receiverControl = undefined
  }
}

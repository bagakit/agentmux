import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { performance } from 'node:perf_hooks'
import { AgentMuxError } from './errors.js'
import type { AgentHookDeliveryObservation, AgentProviderId, NativeHookEnvelope } from './types.js'
import { defaultAgentMuxHookPort } from './runtime-paths.js'
import { HOOK_OWNER_TIMEOUT_MS, HOOK_REQUEST_TIMEOUT_MS, HOOK_RETRY_DELAY_MS } from './agent-hook-delivery.js'

const MAX_BODY_BYTES = 128 * 1024
const MAX_PENDING_EVENTS = 8
const MAX_PENDING_DELIVERIES = 8
// Keep completed and unknown receipts for the sender's two-observation retry window.
// All ingress deadlines use elapsed time; a wall-clock correction cannot expire
// an unknown receipt or turn its observation retry into another owner mutation.
const RECEIPT_RETRY_WINDOW_MS = 2 * (HOOK_REQUEST_TIMEOUT_MS + HOOK_RETRY_DELAY_MS) + HOOK_RETRY_DELAY_MS
const MAX_RECEIPT_BYTES = MAX_PENDING_DELIVERIES * MAX_BODY_BYTES

// Only ingress can establish that the owner never started. An arbitrary owner
// error (even one with the same code) cannot establish that no mutation committed.
class HookQueueTimeoutError extends AgentMuxError {
  constructor() {
    super('Hook observation expired before owner execution; no work was started.', 'HOOK_QUEUE_TIMEOUT')
  }
}

function withHookDeliveryDeadline(
  delivery: Promise<void>,
  controller: AbortController,
  timeoutMs: number,
  onTimeout: () => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout()
      controller.abort()
      reject(new AgentMuxError('Hook owner delivery timed out.', 'HOOK_DELIVERY_TIMEOUT'))
    }, timeoutMs)
    delivery.then(
      () => {
        clearTimeout(timer)
        resolve()
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const value of request) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) throw new AgentMuxError('Hook body exceeds the ingress parsing budget.', 'HOOK_BODY_TOO_LARGE')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function respond(response: ServerResponse, statusCode: number, body = ''): void {
  response.writeHead(statusCode, {
    'x-agentmux-hook-mode': 'observer',
    ...(body ? { 'content-type': 'application/json' } : {}),
    ...(statusCode === 429 || statusCode === 503 ? { 'retry-after': String(HOOK_RETRY_DELAY_MS / 1_000) } : {})
  })
  response.end(body)
}

/** The one synchronous native decision this receipt's original pipe may answer. */
export type HookDecisionKind = 'permission' | 'turn-end'

type HookIngressEvent = {
  receiptId: string
  decision?: HookDecisionKind
  eventName?: string
  payload?: Record<string, unknown>
}

/** The worker's original request: it only offers to wait; ingress chooses the declared decision. */
type HookIngressRequest = Omit<HookIngressEvent, 'decision'> & { decision?: true }

/** The event owner adopts the exact original callback, or ingress releases it without a decision. */
export type HookDecisionAdoption = { permissionCallbackAccepted?: boolean; turnEndCallbackAccepted?: boolean }

function isIngressEvent(value: unknown): value is HookIngressRequest {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (
    typeof record.receiptId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(record.receiptId)
  ) return false
  if (record.decision !== undefined && record.decision !== true) return false
  if (record.eventName !== undefined && typeof record.eventName !== 'string') return false
  if (
    record.payload !== undefined &&
    (!record.payload || typeof record.payload !== 'object' || Array.isArray(record.payload))
  ) return false
  return true
}

export type HookServerEndpoint = {
  url: string
  port: number
}

export type AgentHookBinding = AgentLifecycleHookBinding & { endpoint: HookServerEndpoint & { token: string } }
export type AgentLifecycleHookBinding = {
  bindingId: string
  endpoint: Partial<HookServerEndpoint> & { token: string }
  bindRun(runId: string): Promise<void>
  close(): Promise<void>
}

type DecisionCallback = {
  kind: HookDecisionKind
  response: ServerResponse
  output: Promise<Record<string, unknown> | null>
  resolve(output: Record<string, unknown> | null): void
  finished: Promise<boolean>
  state: 'open' | 'decided' | 'closed'
  decisionSupplied?: boolean
}

type HookReceipt = { fingerprint: string; bytes: number; expiresAt: number; response?: Promise<void>; decision?: DecisionCallback }

type PendingBinding = {
  token: string
  agentSessionId: string
  providerId: AgentProviderId
  runId: string | null
  events: HookIngressEvent[]
  tail: Promise<void>
  pendingDeliveries: number
  accepting: boolean
  closed: boolean
  receipts: Map<string, HookReceipt>
  /** Order in which receipts reached owner admission; it decides which success is newer than a loss. */
  admitted: number
  delivery?: { fact: AgentHookDeliveryObservation; lostThrough: number }
}

/** A request whose body was never readable: it carries no receipt the sender could retry. */
export type HookRequestRefusal = { agentSessionId: string; runId: string | null; code: 'HOOK_BODY_TOO_LARGE' | 'INVALID_HOOK_ENVELOPE' }

export type HookIngressObserver = {
  requestRefused?(refusal: HookRequestRefusal): void
  /** The exact Run's delivery fact was created, escalated or removed; read it with deliveryObservation. */
  deliveryChanged?(agentSessionId: string, runId: string): void
}

export class AgentHookServer {
  private server: Server | null = null
  private endpoint: HookServerEndpoint | null = null
  // `start()` is reached by both cold-start binding restoration and lifecycle operations. Serialize
  // the bind itself: without this, two callers can race, the loser clears `this.server` after its
  // EADDRINUSE, and the winner's healthy listener is then permanently reported as an owner in another
  // process by every later resume attempt.
  private starting: Promise<HookServerEndpoint> | null = null
  private readonly bindings = new Map<string, PendingBinding>()
  /** Bindings that currently hold a delivery loss, by exact [agentSessionId, runId]. */
  private readonly failing = new Map<string, PendingBinding>()
  private readonly retiring = new Set<Promise<void>>()

  constructor(
    // AgentMux owns this callback. It must settle when signal aborts so Hook
    // shutdown can drain without allowing a timed-out retry to race old work.
    private readonly onEvent: (
      event: NativeHookEnvelope,
      signal: AbortSignal
    ) => void | HookDecisionAdoption | Promise<void | HookDecisionAdoption>,
    private readonly port = defaultAgentMuxHookPort(),
    private readonly observer: HookIngressObserver = {},
    /** Which synchronous decision, if any, the Provider declares for this event name. */
    private readonly decisionKind?: (providerId: AgentProviderId, eventName: string | undefined) => HookDecisionKind | undefined,
    private readonly onDecisionCallbackClosed?: (agentSessionId: string, runId: string, receiptId: string, decided: boolean, kind: HookDecisionKind) => void
  ) {}

  async start(): Promise<HookServerEndpoint> {
    if (this.endpoint) return this.endpoint
    if (this.starting) return await this.starting
    this.starting = this.bind()
    try {
      return await this.starting
    } finally {
      this.starting = null
    }
  }

  private async bind(): Promise<HookServerEndpoint> {
    const server = createServer((request, response) => void this.handle(request, response))
    this.server = server
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(this.port, '127.0.0.1', () => resolve())
      })
    } catch (error) {
      this.server = null
      server.close()
      throw error
    }
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Hook server did not bind a TCP port')
    this.endpoint = { url: `http://127.0.0.1:${address.port}/v1/events`, port: address.port }
    return this.endpoint
  }

  getEndpoint(): HookServerEndpoint | null {
    return this.endpoint
  }

  isRunning(): boolean {
    return this.endpoint !== null
  }

  async stop(): Promise<void> {
    if (this.starting) await this.starting.catch(() => {})
    const server = this.server
    this.server = null
    this.endpoint = null
    for (const binding of this.bindings.values()) {
      binding.accepting = false
      binding.closed = true
      this.abstain(binding)
    }
    const serverClosed = server
      ? new Promise<void>((resolve) => server.close(() => resolve()))
      : Promise.resolve()
    const tails = [
      ...[...this.bindings.values()].map((binding) => binding.tail),
      ...this.retiring
    ]
    await Promise.allSettled(tails)
    this.bindings.clear()
    this.retiring.clear()
    server?.closeIdleConnections()
    await serverClosed
  }

  createBinding(agentSessionId: string, providerId: AgentProviderId, requestedBindingId?: string, requestedToken?: string): AgentHookBinding
  createBinding(agentSessionId: string, providerId: AgentProviderId, requestedBindingId: string | undefined, requestedToken: string | undefined, useIngress: boolean): AgentLifecycleHookBinding
  createBinding(
    agentSessionId: string,
    providerId: AgentProviderId,
    requestedBindingId?: string,
    requestedToken?: string,
    useIngress = true
  ): AgentLifecycleHookBinding {
    const endpoint = useIngress ? this.endpoint : null
    if (useIngress && !endpoint) throw new AgentMuxError('Hook server is not running.', 'HOOK_SERVER_NOT_RUNNING')
    const bindingId = requestedBindingId ?? randomBytes(32).toString('base64url')
    const token = requestedToken ?? randomBytes(32).toString('base64url')
    if (!/^[A-Za-z0-9_-]{43}$/u.test(bindingId) || !/^[A-Za-z0-9_-]{43}$/u.test(token)) {
      throw new AgentMuxError('Hook binding identity is invalid.', 'INVALID_HOOK_BINDING')
    }
    if (this.bindings.has(token)) {
      throw new AgentMuxError('Hook binding already exists.', 'HOOK_BINDING_CONFLICT')
    }
    const binding: PendingBinding = {
      token,
      agentSessionId,
      providerId,
      runId: null,
      events: [],
      tail: Promise.resolve(),
      pendingDeliveries: 0,
      accepting: true,
      closed: false,
      receipts: new Map(),
      admitted: 0
    }
    if (useIngress) this.bindings.set(token, binding)
    let closed = false
    return {
      bindingId,
      endpoint: { ...endpoint, token },
      bindRun: async (runId) => {
        if (closed || !binding.accepting || useIngress && this.bindings.get(token) !== binding) {
          throw new AgentMuxError('Hook binding is closed.', 'HOOK_BINDING_CLOSED')
        }
        if (binding.runId !== null && binding.runId !== runId) {
          throw new AgentMuxError('Hook binding already belongs to another Run.', 'HOOK_RUN_MISMATCH')
        }
        binding.runId = runId
        const events = binding.events.splice(0)
        await Promise.all(events.map((event) => this.enqueue(binding, event)))
      },
      close: async () => {
        if (closed) return await binding.tail
        closed = true
        binding.accepting = false
        binding.closed = true
        this.abstain(binding)
        if (this.bindings.get(token) === binding) this.bindings.delete(token)
        const drain = binding.tail
        this.retiring.add(drain)
        try {
          await drain
        } finally {
          this.retiring.delete(drain)
        }
      }
    }
  }

  private decisionCallback(agentSessionId: string, runId: string, receiptId: string, kind: HookDecisionKind): DecisionCallback | undefined {
    for (const binding of this.bindings.values()) {
      if (binding.agentSessionId === agentSessionId && binding.runId === runId && !binding.closed) {
        const callback = binding.receipts.get(receiptId)?.decision
        if (callback?.kind === kind && callback.state === 'open' && !callback.response.destroyed) return callback
      }
    }
    return undefined
  }

  hasPermissionCallback(agentSessionId: string, runId: string, receiptId: string): boolean {
    return this.decisionCallback(agentSessionId, runId, receiptId, 'permission') !== undefined
  }

  hasDecisionCallback(agentSessionId: string, runId: string, receiptId: string, kind: HookDecisionKind): boolean {
    return this.decisionCallback(agentSessionId, runId, receiptId, kind) !== undefined
  }

  /** This writes only the original Hook response. A finish is not stdout or Native adoption. */
  async respondPermission(agentSessionId: string, runId: string, receiptId: string, output: Record<string, unknown> | null): Promise<void> {
    const callback = this.decisionCallback(agentSessionId, runId, receiptId, 'permission')
    if (!callback) throw new AgentMuxError('The original permission Hook callback is closed. Use the original terminal.', 'AGENT_INTERACTION_UNCONFIRMED')
    if (!await this.decide(callback, output)) throw new AgentMuxError('The original permission Hook response delivery is unknown; it will not be resent.', 'AGENT_INTERACTION_UNCONFIRMED')
  }

  /**
   * Answer the original turn-end callback once. `written` means the native process received the
   * complete response; `unknown` never means it was not applied; `closed` means nothing was sent.
   */
  async respondTurnEnd(agentSessionId: string, runId: string, receiptId: string, output: Record<string, unknown>): Promise<'written' | 'unknown' | 'closed'> {
    const callback = this.decisionCallback(agentSessionId, runId, receiptId, 'turn-end')
    if (!callback) return 'closed'
    return await this.decide(callback, output) ? 'written' : 'unknown'
  }

  private async decide(callback: DecisionCallback, output: Record<string, unknown> | null): Promise<boolean> {
    callback.state = 'decided'
    callback.decisionSupplied = output !== null
    callback.resolve(output)
    return await callback.finished
  }

  /** A locally proven pre-dispatch failure returns no decision on that exact original pipe. */
  abstainPermission(agentSessionId: string, runId: string, receiptId: string): void {
    this.abstainDecision(agentSessionId, runId, receiptId, 'permission')
  }

  abstainDecision(agentSessionId: string, runId: string, receiptId: string, kind: HookDecisionKind): void {
    const callback = this.decisionCallback(agentSessionId, runId, receiptId, kind)
    if (callback) { callback.state = 'closed'; callback.resolve(null) }
  }

  private abstain(binding: PendingBinding): void {
    for (const receipt of binding.receipts.values()) if (receipt.decision?.state === 'open') {
      receipt.decision.state = 'closed'
      receipt.decision.resolve(null)
    }
    // A closed binding can no longer deliver, so its loss is no longer a current fact of this Run.
    this.clearDelivery(binding)
  }

  /** This exact Run's current delivery loss, if its live binding holds one. */
  deliveryObservation(agentSessionId: string, runId: string): AgentHookDeliveryObservation | undefined {
    const binding = this.failing.get(JSON.stringify([agentSessionId, runId]))
    return binding?.delivery && !binding.closed ? structuredClone(binding.delivery.fact) : undefined
  }

  /**
   * One lost observation of a live, Run-bound binding. Repeats only move the watermark; the public
   * fact changes when it appears or when owner work may have started for the first time.
   */
  private recordDeliveryLoss(binding: PendingBinding, sequence: number, code: string, accepted: false | 'unknown', reason?: string): void {
    if (binding.closed || binding.runId === null) return
    const current = binding.delivery
    // The reason belongs to the failure that set this code; it never outlives a code change.
    const failure = { accepted, code, ...(reason === undefined ? {} : { reason }) }
    if (current) {
      current.lostThrough = Math.max(current.lostThrough, sequence)
      if (accepted === false || current.fact.accepted === 'unknown') return
      const { reason: _previous, ...kept } = current.fact
      current.fact = { ...kept, ...failure }
    } else {
      binding.delivery = { fact: { run: { runId: binding.runId }, since: Date.now(), ...failure }, lostThrough: sequence }
      this.failing.set(JSON.stringify([binding.agentSessionId, binding.runId]), binding)
    }
    this.deliveryChanged(binding)
  }

  /** Only a receipt admitted after every lost one carries newer native state than they did. */
  private recordDelivered(binding: PendingBinding, sequence: number): void {
    if (binding.delivery && sequence > binding.delivery.lostThrough) this.clearDelivery(binding)
  }

  private clearDelivery(binding: PendingBinding): void {
    if (!binding.delivery) return
    delete binding.delivery
    const key = JSON.stringify([binding.agentSessionId, binding.runId])
    if (this.failing.get(key) === binding) this.failing.delete(key)
    this.deliveryChanged(binding)
  }

  private deliveryChanged(binding: PendingBinding): void {
    if (binding.runId === null) return
    try { this.observer.deliveryChanged?.(binding.agentSessionId, binding.runId) } catch { /* Observation cannot break ingress. */ }
  }

  private openDecisionCallback(binding: PendingBinding, event: HookIngressEvent & { decision: HookDecisionKind }, response: ServerResponse): DecisionCallback {
    let resolve!: DecisionCallback['resolve'], finish!: (delivered: boolean) => void
    const output = new Promise<Record<string, unknown> | null>(done => { resolve = done })
    const finished = new Promise<boolean>(done => { finish = done })
    const callback: DecisionCallback = { kind: event.decision, response, output, resolve, finished, state: 'open' }
    let returnedDecision = false
    response.once('finish', () => { returnedDecision = callback.state === 'decided' && callback.decisionSupplied === true; finish(true) })
    response.once('close', () => {
      callback.state = 'closed'; callback.resolve(null); finish(false)
      const receipt = binding.receipts.get(event.receiptId)
      if (receipt) receipt.expiresAt = performance.now() + RECEIPT_RETRY_WINDOW_MS
      if (binding.runId) {
        try { this.onDecisionCallbackClosed?.(binding.agentSessionId, binding.runId, event.receiptId, returnedDecision, callback.kind) } catch { /* Observation cannot keep the original callback alive. */ }
      }
    })
    if (response.destroyed) { callback.state = 'closed'; callback.resolve(null); finish(false) }
    return callback
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST' || request.url !== '/v1/events') {
      respond(response, 404)
      return
    }
    const authorization = request.headers.authorization
    const token = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : ''
    const binding = token ? this.bindings.get(token) : undefined
    if (!binding) {
      respond(response, 403)
      return
    }
    request.setTimeout(2_000, () => request.destroy())
    let parsed: unknown
    try {
      parsed = JSON.parse(await readBody(request))
      request.setTimeout(0)
    } catch (error) {
      const oversized = error instanceof AgentMuxError && error.code === 'HOOK_BODY_TOO_LARGE'
      const code = oversized ? 'HOOK_BODY_TOO_LARGE' : 'INVALID_HOOK_ENVELOPE'
      respond(response, oversized ? 413 : 400, JSON.stringify({ error: code, stage: 'admission', accepted: false,
        retryable: false, recovery: 'Refresh the native Session observation; the Agent and terminal remain available.' }))
      try { this.observer.requestRefused?.({ agentSessionId: binding.agentSessionId, runId: binding.runId, code }) } catch { /* Diagnostic isolation. */ }
      return
    }
    if (!isIngressEvent(parsed)) {
      respond(response, 400, JSON.stringify({ error: 'invalid_hook_envelope' }))
      return
    }
    const fingerprint = createHash('sha256').update(JSON.stringify({ eventName: parsed.eventName, payload: parsed.payload, ...(parsed.decision ? { decision: true } : {}) },
      (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value)).digest('hex')
    for (const [id, receipt] of binding.receipts) {
      if (receipt.decision?.state !== 'open' && receipt.expiresAt < performance.now()) binding.receipts.delete(id)
    }
    // A willing stdout is not a capability declaration. Unsupported or not-yet-bound
    // candidates remain the original passive observation, never a waiting callback.
    const decisionKind = parsed.decision && binding.runId ? this.decisionKind?.(binding.providerId, parsed.eventName) : undefined
    const event: HookIngressEvent = { receiptId: parsed.receiptId,
      ...(parsed.eventName === undefined ? {} : { eventName: parsed.eventName }),
      ...(parsed.payload === undefined ? {} : { payload: parsed.payload }),
      ...(decisionKind ? { decision: decisionKind } : {}) }
    const existing = binding.receipts.get(parsed.receiptId)
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        respond(response, 409, JSON.stringify({ error: 'hook_receipt_conflict', receiptId: parsed.receiptId }))
        return
      }
      // A reconnect cannot replace the original callback pipe, even with the same receipt.
      if (existing.decision) {
        respond(response, 409, JSON.stringify({ error: 'permission_callback_already_observed' }))
        return
      }
      if (!existing.response) {
        respond(response, 202, JSON.stringify({ stage: 'pending_run', accepted: 'memory', receiptId: parsed.receiptId }))
        return
      }
      try { await existing.response; respond(response, 204) }
      catch (error) { this.deliveryFailed(response, binding, parsed.receiptId, error, null) }
      return
    }
    // Backpressure applies to new work. An existing receipt must retain its
    // original owner outcome and conflict checks while aborted work drains.
    if (!binding.accepting) {
      this.fail(response, binding, parsed.receiptId, 'HOOK_BINDING_RECOVERING', 'admission', false)
      return
    }
    // Receipt metadata consumes a bounded part of the existing in-flight byte budget.
    // Do not evict an acknowledged receipt while its original sender can still retry.
    const receiptBytes = Buffer.byteLength(parsed.receiptId) + 256
    const cachedBytes = [...binding.receipts.values()].reduce((size, receipt) => size + receipt.bytes, 0)
    if (cachedBytes + receiptBytes > MAX_RECEIPT_BYTES) {
      this.fail(response, binding, parsed.receiptId, 'HOOK_RECEIPT_BACKPRESSURE', 'admission', false)
      return
    }
    if (binding.runId === null) {
      if (binding.events.length >= MAX_PENDING_EVENTS) {
        this.fail(response, binding, parsed.receiptId, 'HOOK_PENDING_BACKPRESSURE', 'admission', false)
        return
      }
      binding.receipts.set(parsed.receiptId, { fingerprint, bytes: receiptBytes, expiresAt: Infinity })
      binding.events.push(event)
      respond(response, 202, JSON.stringify({ stage: 'pending_run', accepted: 'memory', receiptId: parsed.receiptId }))
      return
    }
    if (binding.pendingDeliveries >= MAX_PENDING_DELIVERIES) {
      this.fail(response, binding, parsed.receiptId, 'HOOK_DELIVERY_BACKPRESSURE', 'admission', false)
      return
    }
    const decision = event.decision ? this.openDecisionCallback(binding, { ...event, decision: event.decision }, response) : undefined
    binding.receipts.set(parsed.receiptId, { fingerprint, bytes: receiptBytes, expiresAt: Infinity, ...(decision ? { decision } : {}) })
    const sequence = ++binding.admitted
    try {
      await this.enqueue(binding, event)
      this.recordDelivered(binding, sequence)
      if (decision) {
        // Mode is confirmed only after the original event owner adopted the exact callback.
        // Flush before awaiting a person so the worker can leave its bounded observation phase.
        if (decision.state !== 'closed' && !response.destroyed) {
          response.writeHead(200, { 'content-type': 'application/json', 'x-agentmux-hook-mode': 'decision' })
          response.flushHeaders()
        }
        const output = await decision.output
        if (!response.destroyed) {
          if (response.headersSent) response.end(JSON.stringify(output ?? {}))
          else respond(response, 200, JSON.stringify(output ?? {}))
        }
      } else respond(response, 204)
    } catch (error) {
      if (decision) { decision.state = 'closed'; decision.resolve(null) }
      this.deliveryFailed(response, binding, parsed.receiptId, error, sequence)
    }
  }

  /** `sequence` is null when the sender re-reads an outcome this binding already recorded. */
  private deliveryFailed(response: ServerResponse, binding: PendingBinding, receiptId: string, error: unknown, sequence: number | null): void {
    const queued = error instanceof HookQueueTimeoutError
    const code = error instanceof AgentMuxError ? error.code : 'HOOK_DELIVERY_FAILED'
    // A custom Provider/Store can put content or credentials in any Error message.
    // Only fixed Store field diagnostics are safe to copy into a public service notice.
    const message = error instanceof AgentMuxError && code === 'INVALID_AGENT_SESSION_STORE' &&
      /^hookReceipt\.toolInvocation(?:\.(?:nativeSessionId|nativeToolCallId|nativeTurnId|nativeTranscriptPath|toolName|toolInput))? is invalid\.$/u.test(error.message)
      ? error.message : undefined
    this.fail(response, binding, receiptId, code, queued ? 'admission' : 'owner', queued ? false : 'unknown',
      message, sequence)
  }

  /**
   * Answer the sender, then record the lost observation on this Run's one delivery fact. A refusal
   * without its own admission sequence counts at the current high-water mark, so only a receipt
   * admitted after it can clear the fact. A re-read outcome (`sequence` null) is not a new loss.
   */
  private fail(response: ServerResponse, binding: PendingBinding, receiptId: string, code: string,
    stage: 'admission' | 'owner', accepted: false | 'unknown', message?: string, sequence: number | null = binding.admitted): void {
    respond(response, stage === 'admission' && binding.accepting ? 429 : 503,
      JSON.stringify({ error: code, receiptId, stage, accepted, ...(message === undefined ? {} : { message }), retryable: !binding.closed,
        recovery: accepted === 'unknown'
          ? 'Retain the original receipt and verify its result against the native Session source; retry observes the same outcome without repeating owner work. The Agent and terminal remain available.'
          : 'Retry the original receipt after backoff; the Agent and terminal remain available.' }))
    if (sequence !== null) this.recordDeliveryLoss(binding, sequence, code, accepted, message)
  }

  private enqueue(binding: PendingBinding, event: HookIngressEvent): Promise<void> {
    binding.pendingDeliveries += 1
    const deadline = performance.now() + HOOK_REQUEST_TIMEOUT_MS
    let expired = false
    let queueTimer: ReturnType<typeof setTimeout>
    const queueTimeout = new Promise<never>((_resolve, reject) => {
      queueTimer = setTimeout(() => {
        expired = true
        reject(new HookQueueTimeoutError())
      }, HOOK_REQUEST_TIMEOUT_MS)
    })
    const started = binding.tail.catch(() => {}).then(() => {
      clearTimeout(queueTimer)
      if (expired || performance.now() >= deadline) throw new HookQueueTimeoutError()
      return this.publish(binding, event, Math.min(HOOK_OWNER_TIMEOUT_MS, deadline - performance.now()))
    })
    const response = Promise.race([queueTimeout, started.then(async (delivery) => await delivery.response)])
    const drain = started.then(async (delivery) => await delivery.drain).finally(() => {
      binding.pendingDeliveries -= 1
      if (!binding.closed && this.bindings.get(binding.token) === binding) binding.accepting = true
    })
    binding.tail = drain.then(() => {}, () => {})
    const receipt = binding.receipts.get(event.receiptId)
    if (receipt) {
      receipt.response = response
      void response.then(() => { if (!receipt.decision) receipt.expiresAt = performance.now() + RECEIPT_RETRY_WINDOW_MS }, (error: unknown) => {
        // Keep the original response while work drains. Afterward only the
        // ingress-proven not-started case may execute again. Owner rejection or
        // abort is unknown, so preserve its fingerprint and outcome for retry.
        void binding.tail.then(() => {
          if (binding.receipts.get(event.receiptId) !== receipt) return
          if (error instanceof HookQueueTimeoutError) binding.receipts.delete(event.receiptId)
          else receipt.expiresAt = performance.now() + RECEIPT_RETRY_WINDOW_MS
        })
      })
    }
    return response
  }

  private publish(
    binding: PendingBinding,
    event: HookIngressEvent,
    timeoutMs: number
  ): { response: Promise<void>; drain: Promise<void> } {
    if (binding.runId === null) {
      return { response: Promise.resolve(), drain: Promise.resolve() }
    }
    const envelope: NativeHookEnvelope = {
      receiptId: event.receiptId,
      ...(event.decision === 'permission' ? { permissionCallback: true as const } : {}),
      ...(event.decision === 'turn-end' ? { turnEndCallback: true as const } : {}),
      agentSessionId: binding.agentSessionId,
      runId: binding.runId,
      providerId: binding.providerId,
      ...(event.eventName === undefined ? {} : { eventName: event.eventName }),
      ...(event.payload === undefined ? {} : { payload: event.payload })
    }
    const controller = new AbortController()
    let delivery: void | HookDecisionAdoption | Promise<void | HookDecisionAdoption>
    try {
      delivery = this.onEvent(envelope, controller.signal)
    } catch (error) {
      const rejected = Promise.reject(error)
      return { response: rejected, drain: rejected }
    }
    const drain = Promise.resolve(delivery).then(result => {
      const callback = binding.receipts.get(event.receiptId)?.decision
      // Receipt processing is not adoption of a reply target. An unadopted callback must
      // immediately return no decision, rather than hiding the Native reviewer for its deadline.
      if (callback?.state === 'open' && !(callback.kind === 'permission' ? result?.permissionCallbackAccepted : result?.turnEndCallbackAccepted)) {
        callback.state = 'closed'; callback.resolve(null)
      }
    })
    return {
      response: withHookDeliveryDeadline(drain, controller, timeoutMs, () => { binding.accepting = false }),
      drain
    }
  }
}

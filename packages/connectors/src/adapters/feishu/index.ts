import { assertionDescriptor, feishuAuth, isIdentityDescriptor, type FeishuAssertionSource } from './assertion.js'
import { createFeishuSetup } from './setup.js'
import { meetingInvite } from './meeting.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { Readable } from 'node:stream'
import { Client, WSClient, EventDispatcher, AppType, LoggerLevel, defaultHttpInstance, DefaultCache, type HttpInstance, type HttpRequestOptions, type Logger } from '@larksuiteoapi/node-sdk'
import { CONNECTION_API_LIMITS, parseConnectionConfig, type ConnectionConfig, type ConnectionObservation } from '@agentmux/core/connections'
import { observeRead, AgentMuxError } from '@agentmux/core'
import type { ConnectionAdapter } from '../../connection-host.js'
import type { ConnectionIngressTransport, ConnectionIngressReceiver, ConnectionReceiverEnd } from '../../connection-receivers.js'
import type { IngressAuthenticator, VerifiedIngressEvent } from '../../durable-ingress.js'
import { FEISHU_MESSAGE_EVENT, feishuFailure, feishuIdentity, readFeishuMessage, projectFeishuMessage } from './message.js'
import { feishuParentAddressing } from './reply.js'
import { feishuActivityScope } from './protocol.js'
import { activityReporter } from '../conversation-activity.js'
import { isFeishuQuestionSubmit, readFeishuAction } from './action.js'
import { FeishuPublicationAdapter } from './publication.js'
import { createFeishuProfile } from './profile.js'
import { createFeishuEnrollment } from './enrollment.js'
import { createFeishuRooms } from './rooms.js'
import { createFeishuRoomDiscovery } from './room-discovery.js'
import { createFeishuHistory } from './history.js'
import { createFeishuChannelProfiles, contactFailure, type ContactLookup } from './channel-profile.js'
import { createFeishuApi, type FeishuApiScope, type FeishuApiHttpResponse } from './api.js'

export type FeishuAdapterOptions = { http?: HttpInstance; assertions?: FeishuAssertionSource }
/** Only original application identity is needed by the SDK; Host authorization stays outside the leaf. */
export type FeishuClientScope = Pick<ConnectionConfig, 'connectionId' | 'application'>
type NativeApiHttpOptions<D> = HttpRequestOptions<D> & { signal?: AbortSignal; maxRedirects?: number; maxContentLength?: number; validateStatus?: (status: number) => boolean;
  transformResponse?: (data: unknown, headers: Record<string, unknown>, status?: number) => FeishuApiHttpResponse }
type ReceiverState = { config: ConnectionConfig; signal: AbortSignal; closed: boolean; botOpenId: string; ws: WSClient | null }
type Intake = { stage: ConnectionObservation['intake'] }
const newIntake = (): Intake => ({ stage: { state: 'unknown', reason: 'not-started' } })
type Witness = { receiver: ReceiverState; raw: string; intake: Intake }
type RequestScope = { signal?: AbortSignal; contact?: ContactLookup; endRead?(reason: Error): void }
const owners = new Map<string, ReceiverState>()
const applicationKey = (config: Pick<ConnectionConfig, 'application'>) => JSON.stringify([config.application.domain, config.application.appId])
const sameConfig = (left: ConnectionConfig, right: ConnectionConfig) => JSON.stringify(parseConnectionConfig(left)) === JSON.stringify(parseConnectionConfig(right))
const muted = () => undefined
// SDK logs can include credentials, connection tickets and complete platform bodies. No SDK argument leaves this sink.
const safeLogger: Logger = { error: muted, warn: muted, info: muted, debug: muted, trace: muted }
// Adapter-local native observation policy, aligned with the SDK's 15s endpoint-discovery budget.
// Neither value is a platform pong SLA, an Agent timeout or a business-input deadline.
const RECEIVER_HANDSHAKE_MS = 15_000
// One accurate weak HTTP read; never a whole quote, SDK lifetime or write budget.
const READ_OBSERVATION_MS = 15_000
const RECEIVER_PONG_SECONDS = 15
const questionAnswerRefusals: Readonly<Record<string, string>> = {
  INGRESS_QUESTION_ANSWER_INVALID: 'Answer not sent. Choose one option or enter text for every question, then submit.',
  INGRESS_ACTION_UNSUPPORTED: 'Answer not accepted. Open the original conversation to continue.',
  INGRESS_ACTOR_NOT_AUTHORIZED: 'Answer not accepted. Check your access to answer in this conversation.',
  INGRESS_AUTHORITY_REVISED: 'This card can no longer accept an answer. Open the original conversation to continue.'
}

export class FeishuAdapter implements ConnectionAdapter, IngressAuthenticator {
  readonly adapterId = 'feishu'
  readonly hostIdentity?: NonNullable<ConnectionAdapter['hostIdentity']>
  readonly api = createFeishuApi((config, credential, scope, request, signal) => {
    this.configuration(config)
    const read = (client: Client) => client.request<FeishuApiHttpResponse>({
      url: request.path, method: request.method, ...(request.query ? { params: request.query } : {})
    })
    return this.apiRequests.run(scope, () => signal
      ? this.withReadClient(config, credential, read, signal)
      : this.withClient(config, credential, read))
  })
  readonly channelProfiles = createFeishuChannelProfiles((...args) => this.withClient(...args))
  readonly profile = createFeishuProfile((config, credential, call, signal) => this.withClient(config, credential, call, signal))
  readonly setup = createFeishuSetup()
  readonly enrollment = createFeishuEnrollment()
  readonly publication = new FeishuPublicationAdapter(this)
  readonly ingress = this
  readonly readHistory = createFeishuHistory({ withClient: <T>(config: FeishuClientScope, credential: string, call: (client: Client) => Promise<T>, signal?: AbortSignal) => this.withReadClient(config, credential, call, signal) })
  readonly transport: ConnectionIngressTransport = { start: input => this.startReceiver(input) }
  readonly rooms = createFeishuRooms((config, credential, call, signal) => this.withClient(config, credential, call, signal))
  readonly roomDiscovery = createFeishuRoomDiscovery((config, credential, call, signal) => this.withClient(config, credential, call, signal))
  private readonly witnesses = new WeakSet<object>()
  private readonly callback = new AsyncLocalStorage<Witness>()
  private readonly requests = new AsyncLocalStorage<RequestScope>()
  private readonly apiRequests = new AsyncLocalStorage<FeishuApiScope>()
  private readonly clients = new Map<string, { application: string; credential: string; client: Client }>()
  private closed = false
  private clientRetention = (_connectionId: string) => true
  constructor(private readonly options: FeishuAdapterOptions = {}) {
    const source = options.assertions
    if (source) this.hostIdentity = {
      format: source.format,
      identify: async (credential, signal) => {
        const { appId, domain } = assertionDescriptor(credential, source)
        const application = { appId, domain }
        // Only the native bot read authenticates this transient candidate.
        await this.requests.run({ signal }, () => this.bot(this.createClient(application, credential)))
        return { application, name: null }
      }
    }
  }
  setClientRetention(read: (connectionId: string) => boolean): void { this.clientRetention = read }
  releaseConnection(connectionId: string): void { this.clients.delete(connectionId) }
  close(): void { this.closed = true; this.clientRetention = () => false; this.clients.clear() }

  private application(config: FeishuClientScope): void {
    if (config.application.issuer !== undefined || !['open.feishu.cn', 'open.larksuite.com'].includes(config.application.domain)) feishuFailure('FEISHU_APPLICATION_INVALID')
    feishuIdentity(config.application.appId)
  }
  private configuration(config: ConnectionConfig): void {
    if (config.adapterId !== this.adapterId) feishuFailure('FEISHU_APPLICATION_INVALID')
    this.application(config)
  }
  private http(assertionEndpoint?: string, receiverSignal?: AbortSignal, endpoint?: (value: unknown) => void): HttpInstance {
    const transport: HttpInstance = this.options.http ?? defaultHttpInstance as unknown as HttpInstance
    const http = Object.create(transport) as HttpInstance
    http.request = async <T, R = T, D = unknown>(input: HttpRequestOptions<D> & { signal?: AbortSignal }): Promise<R> => {
      const scope = this.requests.getStore()
      const signals = [receiverSignal, scope?.signal, input.signal].filter((signal): signal is AbortSignal => signal !== undefined)
      const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0]
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        if (signal?.aborted) feishuFailure('FEISHU_SDK_REQUEST_CANCELLED')
        const api = this.apiRequests.getStore()
        let request: NativeApiHttpOptions<D> = { ...input, ...(signal ? { signal } : {}) }
        const exchange = assertionEndpoint !== undefined && input.url === assertionEndpoint
        if (assertionEndpoint) {
          const body = input.data as { client_assertion?: unknown; ClientAssertion?: unknown } | undefined
          const assertion = body?.client_assertion ?? body?.ClientAssertion
          if (exchange) {
            if (typeof assertion !== 'string' || !assertion) feishuFailure('FEISHU_AUTHENTICATION_UNCONFIRMED')
            api?.protect(assertion)
            request.maxRedirects = 0
            request.maxContentLength = CONNECTION_API_LIMITS.responseBytes
          } else if (assertion !== undefined) feishuFailure('FEISHU_AUTHENTICATION_UNCONFIRMED')
        }
        if (api && !exchange) {
          if (!input.url || new URL(input.url).origin !== new URL(api.url).origin) feishuFailure('CONNECTION_API_ENDPOINT_UNAVAILABLE')
          for (const [name, value] of Object.entries(input.headers ?? {})) if (name.toLowerCase() === 'authorization' && typeof value === 'string') {
            api.protect(value)
            const token = /^Bearer\s+(.+)$/iu.exec(value)?.[1]
            if (token) api.protect(token)
          }
          request = { ...request, maxRedirects: 0, maxContentLength: CONNECTION_API_LIMITS.responseBytes }
          if (input.url === api.url) {
            if (!Object.entries(input.headers ?? {}).some(([name, value]) => name.toLowerCase() === 'authorization' && typeof value === 'string' && /^Bearer\s+\S/iu.test(value)))
              feishuFailure('CONNECTION_API_AUTHENTICATION_UNCONFIRMED')
            // Client.formatPayload object-merges data. Restore this one original API payload only.
            // The bounded reader owns streamed bytes and their exact unavailable reason. Token JSON remains Axios-bounded.
            request = { ...request, data: api.data as D, responseType: 'stream', maxContentLength: -1, validateStatus: () => true,
              headers: { ...input.headers, ...(typeof api.data === 'string' ? { 'Content-Type': 'application/json' } : {}) },
              transformResponse(data, headers, status) {
                if (!(data instanceof Readable)) return feishuFailure('CONNECTION_API_REQUEST_UNCONFIRMED')
                return { status, body: data, contentType: typeof headers['content-type'] === 'string' ? headers['content-type'] : null,
                  contentLength: typeof headers['content-length'] === 'string' ? headers['content-length'] : null }
              } }
          }
        }
        if (input.url?.endsWith('/callback/ws/endpoint')) endpoint?.(undefined)
        if (scope?.endRead) {
          timer = setTimeout(() => scope.endRead!(new AgentMuxError('This accurate Feishu read exceeded its local observation window.', 'FEISHU_READ_OBSERVATION_EXPIRED')), READ_OBSERVATION_MS)
          timer.unref?.()
        }
        const operation = transport.request<T, R, D>(request)
        const result = scope?.endRead ? await observeRead(operation, signal) : await operation
        if (scope?.endRead) signal?.throwIfAborted()
        if (input.url?.endsWith('/callback/ws/endpoint')) {
          endpoint?.(result)
          const response = result as { code?: unknown; data?: { URL?: unknown } }
          if (response.code === 0) {
            if (typeof response.data?.URL !== 'string') feishuFailure('FEISHU_TRANSPORT_INVALID')
            const url = new URL(response.data.URL)
            if (url.protocol !== 'wss:' || url.username || url.password || url.hash) feishuFailure('FEISHU_TRANSPORT_INVALID')
          }
        }
        return result
      } catch (error) {
        if (scope?.contact && input.url?.endsWith(scope.contact.path)) scope.contact.failure = contactFailure(error)
        if (scope?.endRead && scope.signal?.aborted) throw scope.signal.reason
        return feishuFailure('FEISHU_SDK_REQUEST_FAILED')
      } finally { if (timer) clearTimeout(timer) }
    }
    // The SDK token manager uses post directly rather than request. Keep that exchange in the same caller lifetime.
    http.post = <T, R = T, D = unknown>(url: string, data?: D, options?: HttpRequestOptions<D>): Promise<R> => http.request<T, R, D>({ ...options, method: 'POST', url, ...(data === undefined ? {} : { data }) })
    return http
  }
  private createClient(application: ConnectionConfig['application'], credential: string): Client {
    const auth = feishuAuth(application, credential, 'oauth', this.options.assertions, () => this.requests.getStore()?.signal)
    return new Client({ appId: application.appId, ...auth.params, domain: `https://${application.domain}`, appType: AppType.SelfBuild,
      httpInstance: this.http(auth.endpoint), cache: new DefaultCache(), logger: safeLogger, loggerLevel: LoggerLevel.error })
  }
  private client(config: FeishuClientScope, credential: string): Client {
    this.application(config)
    const application = applicationKey(config), cached = this.clients.get(config.connectionId)
    if (cached?.application === application && cached.credential === credential) return cached.client
    try {
      const client = this.createClient(config.application, credential)
      let retain = false
      try { retain = !this.closed && this.clientRetention(config.connectionId) } catch { /* Only retention is unknown; the admitted call remains available. */ }
      if (retain) this.clients.set(config.connectionId, { application, credential, client })
      return client
    } catch { return feishuFailure('FEISHU_CLIENT_UNAVAILABLE') }
  }
  /** Outbound leaves reuse the official authenticated Client; raw SDK errors never escape this call. */
  async withClient<T>(config: FeishuClientScope, credential: string, call: (client: Client) => Promise<T>, signal?: AbortSignal, contact?: ContactLookup): Promise<T> {
    try { return await this.requests.run({ ...(signal ? { signal } : {}), ...(contact ? { contact } : {}) }, () => call(this.client(config, credential))) }
    catch { return feishuFailure('FEISHU_SDK_REQUEST_FAILED') }
  }
  /** Only declared weak reads borrow this scope. Each actual HTTP exchange gets its own window. */
  private async withReadClient<T>(config: FeishuClientScope, credential: string, call: (client: Client) => Promise<T>, outerSignal?: AbortSignal): Promise<T> {
    const controller = new AbortController(), signal = outerSignal ? AbortSignal.any([outerSignal, controller.signal]) : controller.signal
    signal.throwIfAborted()
    return await this.requests.run({ signal, endRead: reason => controller.abort(reason) }, () => observeRead(call(this.client(config, credential)), signal))
  }
  private async bot(client: Client): Promise<string> {
    try {
      const response = await client.request<{ code?: unknown; bot?: { open_id?: unknown } }>({ url: '/open-apis/bot/v3/info', method: 'GET' })
      if (response.code !== 0) feishuFailure('FEISHU_AUTHENTICATION_UNCONFIRMED')
      return feishuIdentity(response.bot?.open_id)
    } catch { return feishuFailure('FEISHU_AUTHENTICATION_UNCONFIRMED') }
  }
  async test(config: ConnectionConfig, credential: string): Promise<ConnectionObservation> {
    this.configuration(config)
    if (!this.options.assertions && isIdentityDescriptor(credential)) {
      return { authentication: { state: 'unavailable', reason: 'credential-format-unsupported' },
        transport: { state: 'unknown', reason: 'not-started' }, intake: { state: 'unknown', reason: 'not-started' }, delivery: { state: 'unknown', reason: 'not-started' } }
    }
    await this.withClient(config, credential, client => this.bot(client))
    return { authentication: { state: 'ready' }, transport: { state: 'unknown', reason: 'not-started' }, intake: { state: 'unknown', reason: 'not-started' }, delivery: { state: 'unknown', reason: 'not-started' } }
  }
  private current(receiver: ReceiverState): boolean {
    return !receiver.closed && !receiver.signal.aborted && receiver.config.enabled && owners.get(applicationKey(receiver.config)) === receiver
  }
  async verify(config: ConnectionConfig, raw: string, proof?: unknown): Promise<VerifiedIngressEvent> {
    if (!proof || typeof proof !== 'object' || !this.witnesses.has(proof)) feishuFailure('FEISHU_TRANSPORT_PROOF_REQUIRED')
    const witness = proof as Witness, receiver = witness.receiver
    if (witness.raw !== raw || !sameConfig(receiver.config, config) || !this.current(receiver)) feishuFailure('FEISHU_TRANSPORT_PROOF_MISMATCH')
    const action = readFeishuAction(raw, config.application)
    if (action) return action
    const payload = readFeishuMessage(raw, config.application)
    // Original parent/thread IDs stay in raw. Their presence cannot certify a reply to this application.
    if (!this.current(receiver)) feishuFailure('FEISHU_TRANSPORT_PROOF_MISMATCH')
    return projectFeishuMessage(payload, config.application, receiver.botOpenId)
  }
  /** An exact authenticated parent read, performed only after durable admission by the original Host. */
  async qualifyReply(config: ConnectionConfig, event: Readonly<VerifiedIngressEvent>, raw: string, credential: string, signal: AbortSignal): Promise<'reply' | 'message' | 'unknown'> {
    if (event.kind === 'action' || signal.aborted || !event.replyToMessageId || event.unsupportedContent) return 'unknown'
    let parentId: string
    try {
      const payload = readFeishuMessage(raw, config.application), { message, sender } = payload.event
      if (payload.header.event_id !== event.eventId || message.message_id !== event.messageId || message.chat_id !== event.externalConversationId ||
        message.parent_id !== event.replyToMessageId || sender.sender_type !== 'user' || message.chat_type !== 'group' || event.actor.idType !== 'open_id' ||
        sender.sender_id?.open_id !== event.actor.userId || event.actor.application.domain !== config.application.domain || event.actor.application.appId !== config.application.appId) return 'unknown'
      parentId = message.parent_id
    } catch { return 'unknown' }
    let abort!: () => void
    const cancelled = new Promise<'unknown'>(resolve => { abort = () => resolve('unknown'); signal.addEventListener('abort', abort, { once: true }) })
    try {
      const reading = this.withClient(config, credential, async client => {
        const response = await client.request<unknown>({ url: `/open-apis/im/v1/messages/${encodeURIComponent(parentId)}`, method: 'GET', params: { user_id_type: 'open_id' }, signal })
        return signal.aborted ? 'unknown' : feishuParentAddressing(response, config.application, parentId, event.externalConversationId)
      }, signal).catch(() => 'unknown' as const)
      return await Promise.race([reading, cancelled])
    } finally { signal.removeEventListener('abort', abort) }
  }
  private async startReceiver(input: Parameters<ConnectionIngressTransport['start']>[0]): Promise<ConnectionIngressReceiver> {
    const { credential, signal, receive } = input
    const config = parseConnectionConfig(input.config)
    this.configuration(config)
    if (!config.enabled || signal.aborted) feishuFailure('FEISHU_CONNECTION_REVISED')
    const key = applicationKey(config)
    if (owners.has(key)) feishuFailure('FEISHU_RECEIVER_ALREADY_OWNED')
    const receiver: ReceiverState = { config, signal, closed: false, botOpenId: '', ws: null }
    const ended = new AbortController()
    let endpointResult: { reason?: ConnectionReceiverEnd['reason'] } | undefined
    let nativeRetryInterval: number | undefined
    const endpoint = (value: unknown) => {
      endpointResult = undefined
      if (!value || typeof value !== 'object') return
      const result = value as { code?: unknown; data?: { ClientConfig?: { ReconnectInterval?: unknown } } }
      if (typeof result.code !== 'number') return
      if ([403, 514, 1000040350].includes(result.code)) endpointResult = { reason: 'native-rejected' }
      else if ([1, 1000040343].includes(result.code)) endpointResult = { reason: 'native-unavailable' }
      else if (result.code === 0) {
        const interval = result.data?.ClientConfig?.ReconnectInterval
        if (typeof interval === 'number' && interval >= 0 && Number.isSafeInteger(interval * 1000)) nativeRetryInterval = interval * 1000
        endpointResult = {}
      }
    }
    owners.set(key, receiver)
    const finish = (end: ConnectionReceiverEnd) => {
      if (receiver.closed) return
      receiver.closed = true
      signal.removeEventListener('abort', close)
      try { receiver.ws?.close({ force: true }) } catch { /* Only this application's transport is released. */ }
      if (owners.get(key) === receiver) owners.delete(key)
      ended.abort(end)
    }
    const close = () => finish({ automatic: false, reason: 'sdk-ended' })
    const terminal = () => {
      const reason = endpointResult?.reason ?? 'sdk-ended'
      finish({ automatic: reason !== 'native-rejected', reason,
        ...(reason === 'native-rejected' || nativeRetryInterval === undefined ? {} : { retryAt: Date.now() + nativeRetryInterval }) })
    }
    signal.addEventListener('abort', close, { once: true })
    try {
      receiver.botOpenId = await this.withReadClient(config, credential, client => this.bot(client), signal)
      if (!this.current(receiver)) feishuFailure('FEISHU_CONNECTION_REVISED')
      const dispatcher = new EventDispatcher({ logger: safeLogger, loggerLevel: LoggerLevel.error, cache: new DefaultCache() })
      // The SDK keeps one consumer across sockets. Late receipts belong to the
      // connection that presented the event, even after a new socket is ready.
      let intake = newIntake()
      const brand = config.application.domain === 'open.feishu.cn' ? 'feishu' : 'lark'
      const activity = activityReporter(feishuActivityScope(brand, config.application.appId), input.activity, () => this.current(receiver))
      const accept = async (witness: Witness) => {
        try {
          const result = await receive({ raw: witness.raw, transportProof: witness }, () => undefined)
          witness.intake.stage = { state: 'ready' }
          return result
        } catch (error) {
          witness.intake.stage = { state: 'unknown', reason: 'check-failed' }
          throw error
        }
      }
      dispatcher.unregister('app_ticket')
      dispatcher.register({ [FEISHU_MESSAGE_EVENT]: async () => {
        const witness = this.callback.getStore()
        if (!witness || !this.witnesses.has(witness) || witness.receiver !== receiver) feishuFailure('FEISHU_TRANSPORT_PROOF_REQUIRED')
        const payload = readFeishuMessage(witness.raw, config.application)
        // Sender and chat scope are original platform protocol facts, never inferred from message text.
        if (payload.event.sender.sender_type !== 'user' || !['group', 'p2p'].includes(payload.event.message.chat_type)) return
        const accepted = await accept(witness)
        const { chat_type, chat_id } = payload.event.message
        if (activity && witness.intake === intake && accepted.duplicate === null && chat_type === 'group' && /^oc_[\w-]+$/u.test(chat_id))
          this.callback.exit(() => activity(chat_id))
      }, 'vc.bot.meeting_invited_v1': async () => {
        const witness = this.callback.getStore()
        if (!witness || !this.witnesses.has(witness) || witness.receiver !== receiver) feishuFailure('FEISHU_TRANSPORT_PROOF_REQUIRED')
        const invitation = meetingInvite(witness.raw, config.application, receiver.botOpenId)
        if (invitation) input.invited?.(invitation)
      }, 'im.chat.updated_v1': async () => {
        const witness = this.callback.getStore()
        if (!witness || !this.witnesses.has(witness) || witness.receiver !== receiver) feishuFailure('FEISHU_TRANSPORT_PROOF_REQUIRED')
        const payload = JSON.parse(witness.raw) as { schema?: unknown; header?: { app_id?: unknown; event_type?: unknown }; event?: { chat_id?: unknown } }
        if (payload.schema !== '2.0' || payload.header?.app_id !== config.application.appId || payload.header.event_type !== 'im.chat.updated_v1') feishuFailure('FEISHU_EVENT_IDENTITY_MISMATCH')
        input.metadataChanged?.({ kind: 'conversation', externalConversationId: feishuIdentity(payload.event?.chat_id) })
      }, 'card.action.trigger': async () => {
        const witness = this.callback.getStore()
        if (!witness || !this.witnesses.has(witness) || witness.receiver !== receiver) feishuFailure('FEISHU_TRANSPORT_PROOF_REQUIRED')
        const received = await accept(witness)
        if (received.ingress.kind === 'action' && received.ingress.state === 'refused' && isFeishuQuestionSubmit(witness.raw)) {
          const content = questionAnswerRefusals[received.ingress.code ?? '']
          if (content) return { toast: { type: 'warning', content } }
        }
        return {}
      } })
      const invoke = dispatcher.invoke.bind(dispatcher)
      dispatcher.invoke = async (data, params) => {
        if (params?.needCheck !== false || !this.current(receiver) || receiver.ws?.getConnectionStatus().state !== 'connected') feishuFailure('FEISHU_TRANSPORT_PROOF_REQUIRED')
        const witness: Witness = { receiver, raw: JSON.stringify(data), intake }
        this.witnesses.add(witness)
        try { return await this.callback.run(witness, () => invoke(data, params)) }
        catch { return feishuFailure('FEISHU_RECEIVE_FAILED') }
        finally { this.witnesses.delete(witness) }
      }
      const auth = feishuAuth(config.application, credential, 'ws', this.options.assertions, () => signal)
      receiver.ws = new WSClient({ appId: config.application.appId, ...auth.params, domain: `https://${config.application.domain}`,
        httpInstance: this.http(auth.endpoint, signal, endpoint), logger: safeLogger, loggerLevel: LoggerLevel.error,
        wsConfig: { pingTimeout: RECEIVER_PONG_SECONDS }, handshakeTimeoutMs: RECEIVER_HANDSHAKE_MS,
        onReconnecting: () => { intake = newIntake() }, onError: terminal })
      await receiver.ws.start({ eventDispatcher: dispatcher })
      if (!ended.signal.aborted && !this.current(receiver)) feishuFailure('FEISHU_CONNECTION_REVISED')
      if (!ended.signal.aborted && receiver.ws.getConnectionStatus().state === 'idle') feishuFailure('FEISHU_SDK_START_UNCONFIRMED')
      return {
        close, closed: ended.signal,
        lifecycle: () => {
          if (ended.signal.aborted) {
            const end = ended.signal.reason as ConnectionReceiverEnd
            return { state: 'ended', reason: end.reason, ...(end.retryAt === undefined ? {} : { nextAttemptAt: end.retryAt }) }
          }
          const status = receiver.ws!.getConnectionStatus()
          return { state: status.state === 'connected' ? 'ready' : status.state === 'reconnecting' ? 'recovering' : 'starting',
            ...(status.state !== 'reconnecting' || status.nextConnectTime === undefined || status.nextConnectTime <= Date.now()
              ? {} : { nextAttemptAt: status.nextConnectTime }) }
        },
        observation: () => {
          const active = this.current(receiver), state = receiver.ws?.getConnectionStatus().state, connected = state === 'connected'
          return { authentication: active ? { state: 'ready' } : { state: 'unknown', reason: 'not-tested' },
            transport: receiver.closed ? signal.aborted ? { state: 'disabled' } : { state: 'unavailable', reason: 'check-failed' } : active && connected ? { state: 'ready' } : state === 'failed' ? { state: 'unavailable', reason: 'check-failed' } : { state: 'unknown', reason: 'not-started' },
            intake: active && connected ? { ...intake.stage } : { state: 'unknown', reason: 'not-started' }, delivery: { state: 'unknown', reason: 'not-started' } }
        }
      }
    } catch { close(); return feishuFailure('FEISHU_RECEIVER_UNAVAILABLE') }
  }
}

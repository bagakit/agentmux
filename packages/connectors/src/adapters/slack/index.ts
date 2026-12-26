import type { ConnectionConfig, ConnectionObservation } from '@agentmux/core/connections'
import type { ConnectionAdapter } from '../../connection-host.js'
import type { ConnectionIngressTransport, ConnectionReceiverEnd } from '../../connection-receivers.js'
import type { IngressAuthenticator, VerifiedIngressMessage } from '../../durable-ingress.js'
import { application, credentialRejected, SlackClient, type SlackIdentity } from './client.js'
import { channelId, messageTs, object, slackActivityScope, slackFailure, slackId, SlackRateLimit, userId } from './protocol.js'
import { activityReporter } from '../conversation-activity.js'
import { slackPublication } from './publication.js'
import { slackRooms } from './rooms.js'

const owners = new Set<string>()
const pending = { state: 'unknown', reason: 'not-started' } as const
const ready = { state: 'ready' } as const
type Witness = { raw: string; signal: AbortSignal; config: ConnectionConfig; identity: SlackIdentity }

/** Socket Mode tickets are scoped to an app. This adapter accepts one workspace installation per app. */
export class SlackAdapter implements ConnectionAdapter, IngressAuthenticator {
  readonly adapterId = 'slack'
  readonly ingress = this
  readonly client = new SlackClient()
  readonly publication = slackPublication(this.client)
  readonly roomDiscovery = slackRooms(this.client)
  readonly transport: ConnectionIngressTransport = { start: input => this.start(input) }
  private readonly receivers = new Set<AbortController>()
  private readonly proofs = new WeakSet<Witness>()
  close() { for (const receiver of this.receivers) receiver.abort(); this.client.close() }
  releaseConnection(id: string) { this.client.release(id) }
  async identifyCredential(credential: string, signal: AbortSignal) {
    const identity = await this.client.identify(credential, signal)
    return { application: application(identity), name: identity.name }
  }
  async test(config: ConnectionConfig, credential: string): Promise<ConnectionObservation> {
    try {
      await this.client.identity(config, credential, undefined, true)
      return { authentication: ready, transport: pending, intake: pending, delivery: pending }
    } catch (error) {
      return { authentication: { state: credentialRejected(error) ? 'unavailable' : 'unknown',
        reason: 'check-failed' }, transport: pending, intake: pending, delivery: pending }
    }
  }
  readonly profile: NonNullable<ConnectionAdapter['profile']> = { get: async (config, revision, credential, signal) => {
    const bot = await this.client.identity(config, credential, signal, true)
    return { connectionId: config.connectionId, connectionRevision: revision, application: config.application, language: null,
      state: 'observed', profile: bot.name ? { name: bot.name } : {}, metadata: null, botId: bot.bot,
      onlineVersionId: null, reviewingVersionId: null, version: null, managementUrl: 'https://api.slack.com/apps/' + bot.app }
  } }
  async verify(config: ConnectionConfig, raw: string, proof?: unknown): Promise<VerifiedIngressMessage> {
    const witness = proof as Witness
    if (!this.proofs.has(witness) || witness.signal.aborted || raw !== witness.raw || config.adapterId !== this.adapterId ||
      config.connectionId !== witness.config.connectionId || config.application.domain !== 'slack.com' || config.application.issuer !== undefined ||
      config.application.appId !== application(witness.identity).appId) slackFailure('SLACK_TRANSPORT_PROOF_REQUIRED')
    const payload = object(JSON.parse(raw)), event = object(payload.event)
    const channel = channelId(event.channel)
    return { eventId: slackId(payload.event_id, /^Ev[A-Za-z0-9]+$/u), messageId: channel + ':' + messageTs(event.ts),
      actor: { application: { ...config.application }, idType: 'user_id', userId: userId(event.user) },
      externalConversationId: channel, conversationKind: 'group', selection: 'mention', body: typeof event.text === 'string' ? event.text : '',
      ...(event.thread_ts ? { replyToMessageId: channel + ':' + messageTs(event.thread_ts) } : {}),
      ...(typeof event.text !== 'string' || event.files || event.attachments || event.subtype ? { unsupportedContent: true as const } : {}) }
  }
  private async start(input: Parameters<ConnectionIngressTransport['start']>[0]) {
    const { credential, config } = input
    input.signal.throwIfAborted()
    let authentication: ConnectionObservation['authentication'] = pending
    let ownedApp: string | undefined
    const stopped = new AbortController(), ended = new AbortController()
    const signal = AbortSignal.any([input.signal, stopped.signal])
    let helloDeadline: ReturnType<typeof setTimeout> | undefined
    let socket: WebSocket | undefined, connected = false, received = false
    this.receivers.add(stopped)
    const finish = (end: ConnectionReceiverEnd) => {
      if (ended.signal.aborted) return
      clearTimeout(helloDeadline)
      if (ownedApp) owners.delete(ownedApp)
      this.receivers.delete(stopped)
      ended.abort(end); stopped.abort(); socket?.close()
    }
    const retry = (seconds = 5) => finish({ automatic: true, reason: 'check-failed', retryAt: Date.now() + seconds * 1_000 })
    const disconnect = () => retry()
    signal.addEventListener('abort', () => finish({ automatic: false, reason: 'sdk-ended' }), { once: true })
    try {
      const identity = await this.client.identity(config, credential, signal, true)
      signal.throwIfAborted()
      authentication = ready
      input.observeStages?.({ authentication, transport: pending })
      if (owners.has(identity.app)) slackFailure('SLACK_RECEIVER_ALREADY_OWNED')
      ownedApp = identity.app
      owners.add(ownedApp)
      const result = await this.client.read(credential, 'apps.connections.open', {}, signal)
      signal.throwIfAborted()
      const url = new URL(String(result.url))
      if (url.protocol !== 'wss:' || !url.hostname.endsWith('.slack.com') || url.username || url.password || url.port) slackFailure('SLACK_SOCKET_UNCONFIRMED')
      const ws = new WebSocket(url.href)
      socket = ws
      helloDeadline = setTimeout(disconnect, 15_000)
      ws.addEventListener('error', disconnect)
      ws.addEventListener('close', disconnect)
      const activity = activityReporter(slackActivityScope(identity.team), input.activity, () => !signal.aborted && config.enabled)
      // The same native message may be delivered as both message and app_mention.
      // Ordinary events have no durable Agent record. Keep only a bounded ID set.
      const seen = new Set<string>()
      const hint = (event: Record<string, unknown>, eventId: unknown) => {
        if (!activity) return
        try {
          slackId(eventId, /^Ev[A-Za-z0-9]+$/u)
          userId(event.user)
          const channel = channelId(event.channel), id = channel + ':' + messageTs(event.ts)
          if (seen.has(id)) return
          if (seen.size >= 256) seen.delete(seen.values().next().value!)
          seen.add(id)
          activity(channel)
        } catch { /* A malformed observation is not a transport failure. */ }
      }
      const receive = async (data: unknown) => {
        if (signal.aborted) return
        const frame = object(JSON.parse(String(data)))
        if (frame.type === 'disconnect') { disconnect(); return }
        if (frame.type === 'hello') {
          if (object(frame.connection_info).app_id !== identity.app) { finish({ automatic: false, reason: 'check-failed' }); return }
          clearTimeout(helloDeadline)
          connected = true
          return
        }
        if (!connected || typeof frame.envelope_id !== 'string' || !frame.envelope_id || frame.type !== 'events_api') return
        const payload = object(frame.payload)
        if (payload.type !== 'event_callback' || payload.team_id !== identity.team || payload.api_app_id !== identity.app) return
        const event = object(payload.event)
        if (payload.is_ext_shared_channel !== false ||
          payload.context_team_id && payload.context_team_id !== identity.team || event.bot_id || event.user === identity.user ||
          event.user_team && event.user_team !== identity.team || event.source_team && event.source_team !== identity.team ||
          event.team && event.team !== identity.team) return
        if (event.type === 'message') {
          if (event.subtype === undefined && !event.bot_profile && !frame.retry_attempt) hint(event, payload.event_id)
          return
        }
        if (event.type !== 'app_mention') return
        // Slack's deprecated verification token must not enter the durable event.
        delete payload.token
        const raw = JSON.stringify(payload)
        const proof = { raw, config, identity, signal }
        this.proofs.add(proof)
        try {
          const accepted = await input.receive({ raw, transportProof: proof }, () => {
            signal.throwIfAborted()
            ws.send(JSON.stringify({ envelope_id: frame.envelope_id }))
          })
          received = true
          if (activity && accepted.duplicate === null) hint(event, payload.event_id)
        } finally { this.proofs.delete(proof) }
      }
      let work = Promise.resolve()
      ws.addEventListener('message', event => { work = work.then(() => receive(event.data)).catch(disconnect) })
    } catch (error) {
      const rejected = credentialRejected(error)
      if (authentication !== ready) authentication = { state: rejected ? 'unavailable' : 'unknown', reason: 'check-failed' }
      if (rejected) finish({ automatic: false, reason: 'check-failed' })
      else retry(error instanceof SlackRateLimit ? error.retrySeconds : undefined)
    }
    return { closed: ended.signal, close: () => stopped.abort(),
      lifecycle: () => ended.signal.aborted ? { state: 'ended' as const, reason: (ended.signal.reason as ConnectionReceiverEnd).reason }
        : { state: connected ? 'ready' as const : 'starting' as const },
      observation: (): ConnectionObservation => ({ authentication,
        transport: ended.signal.aborted ? { state: 'unavailable', reason: 'check-failed' } : connected ? ready : pending,
        intake: ended.signal.aborted ? { state: 'unknown', reason: 'check-failed' } : received ? ready : pending, delivery: pending }) }
  }
}

import { CloseCodes, WebSocketManager, WebSocketShardEvents, type SessionInfo } from '@discordjs/ws'
import { addAbortListener } from 'node:events'
import { DiscordAPIError } from '@discordjs/rest'
import { GatewayCloseCodes, GatewayIntentBits, Routes, type APIGatewayBotInfo, type GatewayDispatchPayload, type APIMessage, type APIUser } from 'discord-api-types/v10'
import type { ConnectionConfig, ConnectionObservation } from '@agentmux/core/connections'
import type { ConnectionAdapter } from '../../connection-host.js'
import type { IngressAuthenticator, VerifiedIngressEvent } from '../../durable-ingress.js'
import type { ConnectionIngressReceiver, ConnectionIngressTransport, ConnectionReceiverEnd, ConnectionReceiverStages } from '../../connection-receivers.js'
import type { ChannelStoragePort } from '../../channel-storage.js'
import { DiscordClients, type DiscordHttpOptions } from './client.js'
import { DiscordEgress, type ResolveConnectionProxy } from './egress.js'
import { DiscordPublicationAdapter } from './publication.js'
import { observeDiscordConversation } from './metadata.js'
import { createDiscordProfiles, observeDiscordActor } from './profile.js'
import { createDiscordRooms } from './rooms.js'
import { handleDiscordInteraction } from './actions.js'
import { discordAvatar, discordConfig, discordFailure, discordId, discordMessage } from './protocol.js'
import { createDiscordHistory, discordReplyTo } from './history.js'
import { createDiscordApi } from './api.js'

type Receiver = { config: ConnectionConfig; signal: AbortSignal; botId: string }
type Witness = { receiver: Receiver; raw: string; event?: VerifiedIngressEvent }
type ReceiverOwner = { signal: AbortSignal; ended: AbortSignal; released: Promise<void> }
const owners = new Map<string, ReceiverOwner>()
const applicationKey = (config: Pick<ConnectionConfig, 'application'>) => JSON.stringify([config.application.domain, config.application.appId])
const unknown = { state: 'unknown', reason: 'not-started' } as const
const networkErrors = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET'])
const rejectedGateway = new Set<number>([GatewayCloseCodes.AuthenticationFailed, GatewayCloseCodes.InvalidShard, GatewayCloseCodes.ShardingRequired,
  GatewayCloseCodes.InvalidAPIVersion, GatewayCloseCodes.InvalidIntents, GatewayCloseCodes.DisallowedIntents])

function transportFailure(error: unknown): NonNullable<ConnectionObservation['transport']['reason']> {
  const cause = error && typeof error === 'object' ? error as { code?: string; cause?: { code?: string } } : undefined
  const codes = [cause?.code, cause?.cause?.code]
  for (const code of codes) {
    if (code === 'CONNECTION_PROXY_UNSUPPORTED') return 'proxy-unsupported'
    if (code === 'CONNECTION_PROXY_REJECTED') return 'proxy-rejected'
    if (code === 'CONNECTION_PROXY_UNAVAILABLE') return 'proxy-unavailable'
  }
  return codes.some(code => code && networkErrors.has(code)) ? 'network-unavailable' : 'check-failed'
}

function identityFailure(error: unknown): ConnectionReceiverStages {
  if (platformRejected(error) ||
      error && typeof error === 'object' && 'code' in error && error.code === 'DISCORD_APPLICATION_MISMATCH') {
    return { authentication: { state: 'unavailable', reason: 'platform-rejected' }, transport: unknown }
  }
  const reason = transportFailure(error)
  return { authentication: { state: 'unknown', reason: 'not-tested' }, transport: { state: reason === 'check-failed' ? 'unknown' : 'unavailable', reason } }
}

const platformRejected = (error: unknown) => error instanceof DiscordAPIError && (error.status === 401 || error.status === 403)

function storedSession(storage: ChannelStoragePort, shard: number): SessionInfo | null {
  const row = storage.get('gateway-session:' + shard)
  if (!row || row.value.kind === 'json' && row.value.value === null) return null
  const saved = row.value.kind === 'json' ? row.value.value as Partial<SessionInfo> | null : null
  if (!saved || saved.shardId !== shard || !Number.isSafeInteger(saved.shardCount) || !Number.isSafeInteger(saved.sequence) ||
    typeof saved.sessionId !== 'string' || !saved.sessionId || typeof saved.resumeURL !== 'string' || !saved.resumeURL)
    return discordFailure('DISCORD_GATEWAY_CURSOR_UNAVAILABLE')
  return saved as SessionInfo
}

async function waitForRelease(released: Promise<void>, signal: AbortSignal): Promise<void> {
  let abort: Disposable | undefined
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = addAbortListener(signal, () => reject(signal.reason))
  })
  try { await Promise.race([released, cancelled]) }
  finally { abort?.[Symbol.dispose]() }
}

function rejectedReceiver(stages: ConnectionReceiverStages): ConnectionIngressReceiver {
  return { closed: AbortSignal.abort({ automatic: false, reason: 'native-rejected' } satisfies ConnectionReceiverEnd), close() {},
    lifecycle: () => ({ state: 'ended', reason: 'native-rejected' }),
    observation: () => ({ ...stages, intake: unknown, delivery: unknown }) }
}

/** Native SDK lifecycle and authenticated dispatch only; Core and Outbox retain Agent/effect ownership. */
export class DiscordAdapter implements ConnectionAdapter, IngressAuthenticator {
  readonly adapterId = 'discord'
  readonly transport: ConnectionIngressTransport = { start: input => this.startReceiver(input) }
  readonly ingress = this
  readonly channelProfiles
  readonly roomDiscovery
  readonly publication
  readonly clients: DiscordClients
  readonly readHistory
  readonly api
  private readonly witnesses = new WeakSet<Witness>()
  private readonly stores = new Map<string, () => ChannelStoragePort>()
  private readonly egress?: DiscordEgress
  constructor(options: { http?: Partial<DiscordHttpOptions>; connectionProxy?: ResolveConnectionProxy | undefined } = {}) {
    if (options.connectionProxy) this.egress = new DiscordEgress(options.connectionProxy)
    this.clients = new DiscordClients(options.http, this.egress)
    this.api = createDiscordApi(this.clients)
    this.readHistory = createDiscordHistory(this.clients)
    this.channelProfiles = createDiscordProfiles(this.clients)
    this.roomDiscovery = createDiscordRooms(this.clients)
    this.publication = new DiscordPublicationAdapter(this.clients, target => this.stores.get(applicationKey(target))?.())
  }
  setClientRetention(read: (connectionId: string) => boolean): void { this.clients.setClientRetention(read) }
  releaseConnection(connectionId: string): void { this.clients.releaseConnection(connectionId) }
  close(): void { this.clients.close(); this.egress?.close() }
  async identifyCredential(credential: string, signal: AbortSignal) {
    const identity = await this.clients.identifyCredential(credential, signal)
    return { application: { domain: 'discord.com', appId: identity.applicationId }, name: identity.name ?? null }
  }
  readonly profile: NonNullable<ConnectionAdapter['profile']> = { get: async (config, revision, credential, signal) => {
    const bot = await this.clients.identity(config, credential, signal, true)
    const avatarUrl = discordAvatar({ id: bot.botId, avatar: bot.avatar ?? null })
    return { connectionId: config.connectionId, connectionRevision: revision, application: config.application, language: null,
      state: 'observed', botId: bot.botId, profile: { ...(bot.name && { name: bot.name }), ...(avatarUrl && { avatarUrl }) },
      metadata: null, onlineVersionId: null, reviewingVersionId: null, version: null }
  } }
  async test(config: ConnectionConfig, credential: string): Promise<ConnectionObservation> {
    try {
      await this.clients.identity(config, credential, undefined, true)
      return { authentication: { state: 'ready' }, transport: { state: 'unknown', reason: 'not-started' }, intake: { state: 'unknown', reason: 'not-started' }, delivery: { state: 'unknown', reason: 'not-started' } }
    } catch (error) { return { ...identityFailure(error), intake: unknown, delivery: unknown } }
  }
  async verify(config: ConnectionConfig, raw: string, proof?: unknown): Promise<VerifiedIngressEvent> {
    discordConfig(config)
    const witness = proof as Witness
    if (!witness || !this.witnesses.has(witness) || witness.raw !== raw || witness.receiver.signal.aborted || applicationKey(witness.receiver.config) !== applicationKey(config)) return discordFailure('DISCORD_TRANSPORT_PROOF_REQUIRED')
    return witness.event ?? discordMessage(JSON.parse(raw) as GatewayDispatchPayload, config, witness.receiver.botId)
  }
  async qualifyReply(config: ConnectionConfig, event: Readonly<VerifiedIngressEvent>, raw: string, credential: string, signal: AbortSignal): Promise<'reply' | 'message' | 'unknown'> {
    if (event.kind === 'action' || !event.replyToMessageId) return 'message'
    try {
      const payload = JSON.parse(raw) as GatewayDispatchPayload
      if (payload.t !== 'MESSAGE_CREATE' || payload.d.id !== event.messageId || payload.d.channel_id !== event.externalConversationId) return 'unknown'
      if (discordReplyTo(payload.d) !== event.replyToMessageId) return 'message'
      const identity = await this.clients.identity(config, credential, signal)
      const message = await this.clients.rest(config, credential).get(`/channels/${discordId(event.externalConversationId)}/messages/${discordId(event.replyToMessageId)}`, { signal }) as APIMessage
      return message.id === event.replyToMessageId && message.channel_id === event.externalConversationId && message.author?.id ? message.author.id === identity.botId ? 'reply' : 'message' : 'unknown'
    } catch { return 'unknown' }
  }
  private async startReceiver(input: Parameters<ConnectionIngressTransport['start']>[0]): Promise<ConnectionIngressReceiver> {
    const { config, credential, signal } = input
    discordConfig(config)
    const key = applicationKey(config)
    if (signal.aborted) return discordFailure('DISCORD_RECEIVER_CANCELLED')
    const previous = owners.get(key)
    if (previous && (previous.signal.aborted || previous.ended.aborted)) await waitForRelease(previous.released, signal)
    signal.throwIfAborted()
    if (owners.has(key)) return discordFailure('DISCORD_RECEIVER_ALREADY_OWNED')
    const closed = new AbortController()
    let resolveRelease = () => {}
    const released = new Promise<void>(resolve => { resolveRelease = resolve })
    owners.set(key, { signal, ended: closed.signal, released })
    const release = () => { this.stores.delete(key); owners.delete(key); resolveRelease() }
    let started = false
    try {
      let identity: Awaited<ReturnType<DiscordClients['identity']>>
      try { identity = await this.clients.identity(config, credential, signal) }
      catch (error) {
        const stages = identityFailure(error)
        if (stages.authentication.reason === 'platform-rejected') return rejectedReceiver(stages)
        if (!signal.aborted) input.observeStages?.(stages)
        throw error
      }
      signal.throwIfAborted()
      const authentication = { state: 'ready' } as const
      input.observeStages?.({ authentication, transport: unknown })
      let gateway: APIGatewayBotInfo
      try {
        gateway = await this.clients.rest(config, credential).get(Routes.gatewayBot(), { signal }) as APIGatewayBotInfo
        if (!Number.isSafeInteger(gateway.shards) || gateway.shards < 1) return discordFailure('DISCORD_GATEWAY_DISCOVERY_UNCONFIRMED')
      } catch (error) {
        if (!signal.aborted) {
          const reason = platformRejected(error) ? 'platform-rejected' : transportFailure(error)
          const stages = { authentication, transport: { state: 'unavailable', reason } } as const
          if (reason === 'platform-rejected') return rejectedReceiver(stages)
          input.observeStages?.(stages)
        }
        throw error
      }
      signal.throwIfAborted()
      const sessions = new Map<number, SessionInfo | null>()
      try {
        // Read only the shards in this receiver before the SDK can choose IDENTIFY.
        const storage = input.storage()
        for (let shard = 0; shard < gateway.shards; shard++) sessions.set(shard, storedSession(storage, shard))
      } catch (error) {
        input.observeStages?.({ authentication, transport: { state: 'unknown', reason: 'cursor-unavailable' } })
        throw error
      }
      this.stores.set(key, input.storage)
      started = true
      return await this.connectReceiver(input, identity, gateway, sessions, closed, release)
    } finally {
      if (!started) release()
    }
  }

  private async connectReceiver(input: Parameters<ConnectionIngressTransport['start']>[0],
    identity: Awaited<ReturnType<DiscordClients['identity']>>, gateway: APIGatewayBotInfo, sessions: Map<number, SessionInfo | null>, failed: AbortController, release: () => void,
  ): Promise<ConnectionIngressReceiver> {
    const { config, credential, signal } = input
    const authentication = { state: 'ready' } as const
    const receiver: Receiver = { config, signal: AbortSignal.any([signal, failed.signal]), botId: identity.botId }
    const ready = new Set<number>(), cursorFailures = new Set<number>()
    // RESUME can replay dispatches before RESUMED. Retire only the disconnected
    // shard's evidence and keep late custody callbacks on their original socket.
    const intake = new Map<number, { observed: boolean; callbackFailure: string | null }>()
    const disconnect = (shard: number) => { ready.delete(shard); intake.delete(shard) }
    const storage = () => input.storage()
    const observeActor = (user: APIUser, kind: 'incoming-message' | 'incoming-action', externalConversationId?: string) => {
      try {
        const actor = { application: config.application, idType: 'snowflake', userId: user.id }, local = storage()
        const previous = this.channelProfiles.readActor({ actor, storage: local }), observed = observeDiscordActor(local, actor, user, { kind, ...(externalConversationId && { externalConversationId }) })
        if (previous.profile?.name !== observed.profile?.name || previous.profile?.avatarUrl !== observed.profile?.avatarUrl) input.metadataChanged?.({ kind: 'actor', actor })
      } catch { /* Display observations cannot reject authenticated input or callbacks. */ }
    }
    const saveSession = (id: number, session: SessionInfo | null) => {
      try { const original = storage().get('gateway-session:' + id); storage().put({ key: 'gateway-session:' + id, expectedRevision: original?.revision ?? null, value: { kind: 'json', value: session } }); cursorFailures.delete(id) }
      catch { cursorFailures.add(id) /* The original ingress remains durable; an older cursor may safely replay deduplicated events. */ }
    }
    // Freeze the exact discovery response. The SDK owns wire protocol and shard lifecycle.
    const manager = new class extends WebSocketManager {
      override async fetchGatewayInformation() { return gateway }
    }({ token: credential, rest: this.clients.rest(config, credential), receiverSignal: failed.signal,
      intents: GatewayIntentBits.Guilds | GatewayIntentBits.GuildMessages | GatewayIntentBits.DirectMessages | GatewayIntentBits.MessageContent,
      ...(this.egress ? { webSocketAgent: (url: string) => this.egress!.gatewayAgent(url) } : {}),
      retrieveSessionInfo: id => sessions.get(id) ?? null,
      updateSessionInfo: (id, info) => { sessions.set(id, info); if (info === null && !receiver.signal.aborted) saveSession(id, null) },
      identifyProperties: { os: process.platform, browser: 'AgentMux', device: 'AgentMux' } })
    const finish = (end: ConnectionReceiverEnd) => {
      if (failed.signal.aborted) return
      signal.removeEventListener('abort', close)
      failed.abort(end)
      void Promise.resolve(manager.destroy({ code: CloseCodes.Resuming })).finally(release).catch(() => {})
    }
    const close = () => finish({ automatic: false, reason: 'sdk-ended' })
    signal.addEventListener('abort', close, { once: true })
    let gatewayIssue: ConnectionObservation['transport']['reason'] | undefined
    const markReady = (shard: number) => { ready.add(shard); if (ready.size === gateway.shards) gatewayIssue = undefined }
    manager.on(WebSocketShardEvents.Ready, (event, shard) => {
      if (event.user.id === identity.botId) markReady(shard)
      else {
        gatewayIssue = 'platform-rejected'
        finish({ automatic: false, reason: 'native-rejected' })
      }
    })
    manager.on(WebSocketShardEvents.Resumed, shard => markReady(shard))
    manager.on(WebSocketShardEvents.Closed, (code, shard) => {
      if (receiver.signal.aborted) return
      disconnect(shard)
      if (!rejectedGateway.has(code)) return
      gatewayIssue = 'platform-rejected'
      input.observeStages?.({ authentication, transport: { state: 'unavailable', reason: gatewayIssue } })
      queueMicrotask(() => finish({ automatic: false, reason: 'native-rejected' }))
    })
    manager.on(WebSocketShardEvents.Error, (_error, shard) => disconnect(shard))
    manager.on(WebSocketShardEvents.SocketError, (error, shard) => {
      if (receiver.signal.aborted) return
      disconnect(shard)
      gatewayIssue = transportFailure(error)
      input.observeStages?.({ authentication, transport: { state: 'unavailable', reason: gatewayIssue } })
    })
    // This only serializes native custody/ACK for a shard. DurableIngress owns all saved messages and Agent input.
    const tails = new Map<number, Promise<void>>()
    manager.on(WebSocketShardEvents.Dispatch, (payload, shard) => {
      const originalSession = sessions.get(shard)
      const socket = intake.get(shard) ?? { observed: false, callbackFailure: null }
      if (!intake.has(shard)) intake.set(shard, socket)
      const previous = tails.get(shard) ?? Promise.resolve()
      const work = previous.then(async () => {
        if (receiver.signal.aborted) return
        if (payload.t === 'CHANNEL_UPDATE' || payload.t === 'THREAD_UPDATE') {
          try { if (typeof payload.d.name === 'string' || payload.d.name === null) observeDiscordConversation({ config, storage: storage() }, payload.d); input.metadataChanged?.({ kind: 'conversation', externalConversationId: discordId(payload.d.id) }) } catch { /* Optional rename observations do not gate custody or Agent input. */ }
        }
        if (payload.t === 'INTERACTION_CREATE') {
          let custodyFailed = false
          try { await handleDiscordInteraction({ config, interaction: payload.d, botId: identity.botId, rest: this.clients.rest(config, credential), signal: receiver.signal,
            ...(input.questionForm ? { questionForm: input.questionForm } : {}),
            callbackObservation: confirmed => { if (!confirmed) socket.callbackFailure = payload.d.id; else if (socket.callbackFailure === payload.d.id) socket.callbackFailure = null },
            receive: async (event, acknowledge) => {
              const witness: Witness = { receiver, raw: JSON.stringify(payload), event }; this.witnesses.add(witness)
              try {
                const saved = await input.receive({ raw: witness.raw, transportProof: witness }, acknowledge)
                socket.observed = true
                return saved
              }
              catch (error) { custodyFailed = true; throw error }
              finally { this.witnesses.delete(witness) }
            } }) } catch (error) { if (custodyFailed) throw error; socket.callbackFailure = payload.d.id }
          const user = payload.d.member?.user ?? payload.d.user
          if (payload.d.application_id === config.application.appId && user && !user.bot) observeActor(user, 'incoming-action', payload.d.channel_id)
        }
        if (payload.t === 'MESSAGE_CREATE') {
          const message = payload.d
          if (message.author.id === identity.botId && message.nonce !== undefined) {
            try { const original = storage().get('effect:nonce:' + String(message.nonce)); storage().put({ key: 'effect:nonce:' + String(message.nonce), expectedRevision: original?.revision ?? null,
              value: { kind: 'json', value: { applicationId: config.application.appId, channelId: discordId(message.channel_id), messageId: discordId(message.id) } } }) } catch { /* Only the original publication witness is unconfirmed; native input still works. */ }
          } else if (!message.author.bot && !message.webhook_id) {
            const witness = { receiver, raw: JSON.stringify(payload) }; this.witnesses.add(witness)
            try { await input.receive({ raw: witness.raw, transportProof: witness }, () => undefined); socket.observed = true }
            finally { this.witnesses.delete(witness) }
            observeActor(message.author as APIUser, 'incoming-message', message.channel_id)
          }
        }
        if (!receiver.signal.aborted && originalSession && sessions.get(shard)?.sessionId === originalSession.sessionId)
          saveSession(shard, { ...originalSession, sequence: payload.s })
      }).catch(() => finish({ automatic: true, reason: 'check-failed' }))
      tails.set(shard, work)
    })
    const intakeObservation = (): ConnectionObservation['intake'] => {
      if (cursorFailures.size) return { state: 'unknown', reason: 'cursor-unavailable' }
      const unconfirmed = { state: 'unknown', reason: 'check-failed' } as const
      if (failed.signal.aborted || ready.size !== gateway.shards) return unconfirmed
      let observed = false
      for (const socket of intake.values()) {
        if (socket.callbackFailure) return unconfirmed
        observed ||= socket.observed
      }
      return observed ? { state: 'ready' } : unknown
    }
    const result: ConnectionIngressReceiver = { close, closed: failed.signal,
      lifecycle: () => failed.signal.aborted ? { state: 'ended', reason: (failed.signal.reason as ConnectionReceiverEnd).reason }
        : { state: ready.size === gateway.shards ? 'ready' : 'recovering' },
      observation: () => ({ authentication, transport: failed.signal.aborted || gatewayIssue ? { state: 'unavailable', reason: gatewayIssue ?? 'check-failed' }
        : ready.size === gateway.shards ? { state: 'ready' } : { state: 'unknown', reason: 'check-failed' },
        intake: intakeObservation(), delivery: unknown }) }
    try {
      await manager.connect()
    } catch (error) {
      if (!signal.aborted && failed.signal.reason?.reason === 'native-rejected') return result
      if (!signal.aborted) input.observeStages?.({ authentication, transport: { state: 'unavailable', reason: gatewayIssue ?? transportFailure(error) } })
      close()
      return discordFailure('DISCORD_RECEIVER_UNAVAILABLE')
    }
    return result
  }
}

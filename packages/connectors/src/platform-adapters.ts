import { createFeishuContextChannel } from './adapters/feishu/context-channel.js'
import { SLACK_PUBLICATION, prepareSlackPublication, slackRateLimitScopes } from './adapters/slack/publication.js'
import { AgentMuxError } from '@agentmux/core'
import type { ConnectionAdapter } from './connection-host.js'
import { FeishuPublicationAdapter } from './adapters/feishu/publication.js'
import { createFeishuLinkPreview } from './adapters/feishu/link-preview.js'
import type { FeishuAssertionSource } from './adapters/feishu/assertion.js'
export type { FeishuAssertionSource } from './adapters/feishu/assertion.js'
import { FEISHU_ENROLLMENT_PROTOCOL } from './adapters/feishu/enrollment-protocol.js'
import { DISCORD_PUBLICATION, prepareDiscordPublication } from './adapters/discord/render.js'
import { createDiscordMetadataCache, readDiscordActor } from './adapters/discord/metadata-cache.js'
import { createFeishuChannelProfiles } from './adapters/feishu/channel-profile.js'
import { FEISHU_API_DESCRIPTION, validateFeishuApiRequest } from './adapters/feishu/api.js'
import { DISCORD_API_DESCRIPTION, validateDiscordApiRequest } from './adapters/discord/api.js'
import { TELEGRAM_PUBLICATION, prepareTelegramPublication, telegramRateLimitScopes } from './adapters/telegram/publication.js'
import { TELEGRAM_API_DESCRIPTION, validateTelegramApiRequest } from './adapters/telegram/api.js'

/** Compose a trusted third-party connector with the same lazy platform leaves as the built-in adapter. */
export function createFeishuConnectionAdapter(assertions?: FeishuAssertionSource): ConnectionAdapter {
  let feishuRetention = (_connectionId: string) => true
  let feishuClosed = false
  let feishuAdapter: import('./adapters/feishu/index.js').FeishuAdapter | undefined
  let loading: Promise<import('./adapters/feishu/index.js').FeishuAdapter> | undefined
  const feishu = () => loading ??= import('./adapters/feishu/index.js').then(({ FeishuAdapter }) => {
    feishuAdapter = new FeishuAdapter(assertions ? { assertions } : {})
    feishuAdapter.setClientRetention(id => !feishuClosed && feishuRetention(id))
    return feishuAdapter
  }).catch(() => {
    loading = undefined
    throw new AgentMuxError('The connection adapter is unavailable. Existing Agents are retained.', 'CONNECTION_ADAPTER_UNAVAILABLE')
  })
  return {
    adapterId: 'feishu',
    ...(assertions ? { hostIdentity: {
      format: assertions.format, identify: async (...input) => (await feishu()).hostIdentity!.identify(...input)
    } } : {}),
    linkPreview: createFeishuLinkPreview(),
    api: { description: FEISHU_API_DESCRIPTION, validate: validateFeishuApiRequest,
      request: async (...input) => (await feishu()).api.request(...input),
      readMessageImage: async (...input) => (await feishu()).api.readMessageImage!(...input) },
    setClientRetention: read => { feishuRetention = read },
    releaseConnection: connectionId => feishuAdapter?.releaseConnection(connectionId),
    close: () => { feishuClosed = true; feishuRetention = () => false; feishuAdapter?.close() },
    channelProfiles: createFeishuChannelProfiles(async (config, credential, call, signal) => (await feishu()).withClient(config, credential, call, signal)),
    profile: {
      get: async (config, revision, credential, signal) => (await feishu()).profile.get(config, revision, credential, signal)
    },
    setup: {
      domains: ['open.feishu.cn'],
      begin: async (input, signal) => (await feishu()).setup.begin(input, signal),
      advance: async (input, signal) => (await feishu()).setup.advance(input, signal),
      enrollmentContinuation: { domains: ['open.feishu.cn'], resume: async input => (await feishu()).setup.enrollmentContinuation!.resume(input) },
      applicationConfiguration: {
        domains: ['open.feishu.cn'],
        applicationProfile: {
          plan: async (...input) => (await feishu()).setup.applicationConfiguration!.applicationProfile!.plan(...input),
          uploadAvatar: async (...input) => (await feishu()).setup.applicationConfiguration!.applicationProfile!.uploadAvatar(...input),
          update: async (...input) => (await feishu()).setup.applicationConfiguration!.applicationProfile!.update(...input),
          publicationDraft: async (...input) => (await feishu()).setup.applicationConfiguration!.applicationProfile!.publicationDraft(...input)
        },
        initialPublicationDraft: async input => (await feishu()).setup.applicationConfiguration!.initialPublicationDraft!(input),
        publicationPlan: async (...input) => (await feishu()).setup.applicationConfiguration!.publicationPlan(...input),
        createVersion: async (input, signal) => (await feishu()).setup.applicationConfiguration!.createVersion(input, signal),
        submitVersion: async (input, signal) => (await feishu()).setup.applicationConfiguration!.submitVersion(input, signal),
        messagingCapability: async state => (await feishu()).setup.applicationConfiguration!.messagingCapability(state),
        eventTransportCapability: async state => (await feishu()).setup.applicationConfiguration!.eventTransportCapability(state),
        usePersistentConnection: async (input, signal) => (await feishu()).setup.applicationConfiguration!.usePersistentConnection(input, signal),
        callbackTransportCapability: async state => (await feishu()).setup.applicationConfiguration!.callbackTransportCapability!(state),
        usePersistentCallback: async (input, signal) => (await feishu()).setup.applicationConfiguration!.usePersistentCallback!(input, signal),
        cardActionsCapability: async state => (await feishu()).setup.applicationConfiguration!.cardActionsCapability!(state),
        addCardActions: async (input, signal) => (await feishu()).setup.applicationConfiguration!.addCardActions!(input, signal),
        permissionPlan: async (...input) => (await feishu()).setup.applicationConfiguration!.permissionPlan(...input),
        messageReceptionPlan: async (...input) => (await feishu()).setup.applicationConfiguration!.messageReceptionPlan(...input),
        addMessageReception: async (input, signal) => (await feishu()).setup.applicationConfiguration!.addMessageReception(input, signal),
        addApplicationPermissions: async (input, signal) => (await feishu()).setup.applicationConfiguration!.addApplicationPermissions(input, signal),
        enableMessaging: async (input, signal) => (await feishu()).setup.applicationConfiguration!.enableMessaging(input, signal)
      },
      applicationInspection: {
        domains: ['open.feishu.cn'],
        inspect: async (input, signal) => (await feishu()).setup.applicationInspection!.inspect(input, signal),
        read: async (input, signal) => (await feishu()).setup.applicationInspection!.read!(input, signal)
      }
    },
    enrollment: {
      protocolId: FEISHU_ENROLLMENT_PROTOCOL,
      domains: [{ domain: 'open.feishu.cn', label: 'Feishu' }],
      begin: async (input, signal) => (await feishu()).enrollment.begin(input, signal),
      advance: async (input, signal) => (await feishu()).enrollment.advance(input, signal),
      upload: async (input, signal) => (await feishu()).enrollment.upload(input, signal),
      create: async (input, signal) => (await feishu()).enrollment.create(input, signal),
      credential: async (input, signal) => (await feishu()).enrollment.credential(input, signal)
    },
    publication: new FeishuPublicationAdapter({ withClient: async (config, credential, call, signal) => (await feishu()).withClient(config, credential, call, signal) }),
    test: async (config, credential) => (await feishu()).test(config, credential),
    ingress: {
      adapterId: 'feishu',
      verify: async (config, raw, proof) => (await feishu()).verify(config, raw, proof),
      qualifyReply: async (config, event, raw, credential, signal) => (await feishu()).qualifyReply(config, event, raw, credential, signal),
      readHistory: async (...input) => (await feishu()).readHistory(...input)
    },
    transport: { start: async input => (await feishu()).transport.start(input) },
    roomDiscovery: {
      list: async (input, credential, signal) => (await feishu()).roomDiscovery.list(input, credential, signal),
      search: async (input, credential, signal) => (await feishu()).roomDiscovery.search(input, credential, signal),
      get: async (input, credential, signal) => (await feishu()).roomDiscovery.get(input, credential, signal),
      members: async (input, credential, signal) => (await feishu()).roomDiscovery.members(input, credential, signal),
      createLink: async (input, credential, signal) => (await feishu()).roomDiscovery.createLink!(input, credential, signal)
    },
    rooms: {
      create: async (input, credential, signal) => (await feishu()).rooms.create(input, credential, signal),
      addMembers: async (input, credential, signal) => (await feishu()).rooms.addMembers(input, credential, signal)
    }
  }
}

/** Built-in leaves stay unloaded until an explicit adapter operation or receiver consumes them. */
export function createBuiltinConnectionAdapters(connectionProxy?: import('./adapters/discord/egress.js').ResolveConnectionProxy): readonly ConnectionAdapter[] {
  let discordClosed = false
  let discordRetention = (_connectionId: string) => true
  let discordAdapterOwner: import('./adapters/discord/index.js').DiscordAdapter | undefined
  let discordLoading: Promise<import('./adapters/discord/index.js').DiscordAdapter> | undefined
  const discord = () => discordLoading ??= import('./adapters/discord/index.js').then(({ DiscordAdapter }) => {
    discordAdapterOwner = new DiscordAdapter({ connectionProxy })
    discordAdapterOwner.setClientRetention(id => !discordClosed && discordRetention(id))
    return discordAdapterOwner
  }).catch(() => {
    discordLoading = undefined
    throw new AgentMuxError('The connection adapter is unavailable. Existing Agents are retained.', 'CONNECTION_ADAPTER_UNAVAILABLE')
  })
  const discordProfiles = createDiscordMetadataCache()
  const discordAdapter: ConnectionAdapter = {
    adapterId: DISCORD_PUBLICATION.adapterId,
    api: { description: DISCORD_API_DESCRIPTION, validate: validateDiscordApiRequest,
      authenticate: async (...input) => (await discord()).api.authenticate(...input),
      request: async (...input) => (await discord()).api.request(...input) },
    setClientRetention: read => { discordRetention = read },
    releaseConnection: connectionId => discordAdapterOwner?.releaseConnection(connectionId),
    close: () => { discordClosed = true; discordRetention = () => false; discordAdapterOwner?.close() },
    test: async (...input) => (await discord()).test(...input),
    identifyCredential: async (...input) => (await discord()).identifyCredential(...input),
    ingress: { adapterId: DISCORD_PUBLICATION.adapterId, verify: async (...input) => (await discord()).verify(...input), qualifyReply: async (...input) => (await discord()).qualifyReply(...input), readHistory: async (...input) => (await discord()).readHistory(...input) },
    transport: { start: async input => (await discord()).transport.start(input) },
    publication: { ...DISCORD_PUBLICATION, supportedRenderVersions: [DISCORD_PUBLICATION.renderVersion], prepare: prepareDiscordPublication,
      images: { maxBytes: 16 * 1024 * 1024, accepts: () => true }, files: { maxBytes: 16 * 1024 * 1024, accepts: () => true },
      dispatch: async (...input) => (await discord()).publication.dispatch(...input), inspect: async (...input) => (await discord()).publication.inspect(...input) },
    roomDiscovery: {
      list: async (...input) => (await discord()).roomDiscovery.list(...input), search: async (...input) => (await discord()).roomDiscovery.search(...input),
      get: async (...input) => (await discord()).roomDiscovery.get(...input), members: async (...input) => (await discord()).roomDiscovery.members(...input),
      member: async (...input) => (await discord()).roomDiscovery.member!(...input), createLink: async (...input) => (await discord()).roomDiscovery.createLink!(...input)
    },
    channelProfiles: {
      readActor: input => readDiscordActor(input),
      refreshActor: async (...input) => (await discord()).channelProfiles.refreshActor(...input),
      getMetadata: input => discordProfiles.getMetadata!(input), listMetadata: input => discordProfiles.listMetadata!(input), clearMetadata: input => discordProfiles.clearMetadata!(input),
      refreshConversation: async (...input) => (await discord()).channelProfiles.refreshConversation!(...input)
    }
  }
  let telegramOwner: import('./adapters/telegram/index.js').TelegramAdapter | undefined
  let telegramLoading: Promise<import('./adapters/telegram/index.js').TelegramAdapter> | undefined
  let telegramClosed = false
  const telegram = () => telegramLoading ??= import('./adapters/telegram/index.js').then(({ TelegramAdapter }) => {
    telegramOwner = new TelegramAdapter()
    if (telegramClosed) telegramOwner.close()
    return telegramOwner
  }).catch(() => {
    telegramLoading = undefined
    throw new AgentMuxError('The connection adapter is unavailable. Existing Agents are retained.', 'CONNECTION_ADAPTER_UNAVAILABLE')
  })
  const telegramAdapter: ConnectionAdapter = {
    adapterId: TELEGRAM_PUBLICATION.adapterId,
    releaseConnection: id => telegramOwner?.releaseConnection(id),
    close: () => { telegramClosed = true; telegramOwner?.close() },
    test: async (...input) => (await telegram()).test(...input),
    identifyCredential: async (...input) => (await telegram()).identifyCredential(...input),
    api: { description: TELEGRAM_API_DESCRIPTION, validate: validateTelegramApiRequest, request: async (...input) => (await telegram()).api.request(...input) },
    profile: { get: async (...input) => (await telegram()).profile.get(...input) },
    ingress: { adapterId: TELEGRAM_PUBLICATION.adapterId, verify: async (...input) => (await telegram()).verify(...input), qualifyReply: async (...input) => (await telegram()).qualifyReply(...input) },
    transport: { start: async input => (await telegram()).transport.start(input) },
    publication: { ...TELEGRAM_PUBLICATION, supportedRenderVersions: [TELEGRAM_PUBLICATION.renderVersion], prepare: prepareTelegramPublication, rateLimitScopes: telegramRateLimitScopes,
      dispatch: async (...input) => (await telegram()).publication.dispatch(...input) },
    roomDiscovery: { list: async (...input) => (await telegram()).roomDiscovery.list(...input), search: async (...input) => (await telegram()).roomDiscovery.search(...input),
      get: async (...input) => (await telegram()).roomDiscovery.get(...input), members: async (...input) => (await telegram()).roomDiscovery.members(...input),
      member: async (...input) => (await telegram()).roomDiscovery.member!(...input), createLink: async (...input) => (await telegram()).roomDiscovery.createLink!(...input) }
  }
  let slackOwner: import('./adapters/slack/index.js').SlackAdapter | undefined
  let slackClosed = false
  const slack = async () => {
    const { SlackAdapter } = await import('./adapters/slack/index.js')
    if (slackClosed) throw new AgentMuxError('This Slack adapter has closed. Existing Agents are retained.', 'CONNECTION_ADAPTER_UNAVAILABLE')
    return slackOwner ??= new SlackAdapter()
  }
  const slackAdapter: ConnectionAdapter = {
    adapterId: SLACK_PUBLICATION.adapterId,
    releaseConnection: id => slackOwner?.releaseConnection(id),
    close: () => { slackClosed = true; slackOwner?.close() },
    identifyCredential: async (...input) => (await slack()).identifyCredential(...input),
    test: async (...input) => (await slack()).test(...input),
    profile: { get: async (...input) => (await slack()).profile.get(...input) },
    ingress: { adapterId: SLACK_PUBLICATION.adapterId, verify: async (...input) => (await slack()).verify(...input) },
    transport: { start: async input => (await slack()).transport.start(input) },
    publication: { ...SLACK_PUBLICATION, supportedRenderVersions: [SLACK_PUBLICATION.renderVersion], prepare: prepareSlackPublication, rateLimitScopes: slackRateLimitScopes,
      dispatch: async (...input) => (await slack()).publication.dispatch(...input) },
    roomDiscovery: {
      list: async (...input) => (await slack()).roomDiscovery.list(...input), search: async (...input) => (await slack()).roomDiscovery.search(...input),
      get: async (...input) => (await slack()).roomDiscovery.get(...input), members: async (...input) => (await slack()).roomDiscovery.members(...input)
    }
  }
  return [createFeishuConnectionAdapter(), discordAdapter, telegramAdapter, slackAdapter]
}

/** User-channel authority is independent of bot enrollment and room bindings. */
export function createUserContextChannels(): import('@agentmux/core').UserContextChannel[] {
  return [createFeishuContextChannel()]
}

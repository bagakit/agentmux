import { SLACK_PUBLICATION, prepareSlackPublication, slackRateLimitScopes } from '../adapters/slack/publication.js'
import { AgentMuxError, type ContextCapability } from '@agentmux/core'
import type { ConnectionAdapter } from '../connection-host.js'
import { DISCORD_PUBLICATION, prepareDiscordPublication } from '../adapters/discord/render.js'
import { createDiscordMetadataCache, readDiscordActor } from '../adapters/discord/metadata-cache.js'
import { DISCORD_API_DESCRIPTION, validateDiscordApiRequest } from '../adapters/discord/api.js'
import { TELEGRAM_PUBLICATION, prepareTelegramPublication, telegramRateLimitScopes } from '../adapters/telegram/publication.js'
import { TELEGRAM_API_DESCRIPTION, validateTelegramApiRequest } from '../adapters/telegram/api.js'
import { createFeishuConnectionAdapter } from './feishu.js'

export { createFeishuConnectionAdapter, type FeishuAssertionSource } from './feishu.js'

/** Built-in leaves stay unloaded until an explicit adapter operation or receiver consumes them. */
export function createBuiltinConnectionAdapters(connectionProxy?: import('../adapters/discord/egress.js').ResolveConnectionProxy): readonly ConnectionAdapter[] {
  let discordClosed = false
  let discordRetention = (_connectionId: string) => true
  let discordAdapterOwner: import('../adapters/discord/index.js').DiscordAdapter | undefined
  let discordLoading: Promise<import('../adapters/discord/index.js').DiscordAdapter> | undefined
  const discord = () => discordLoading ??= import('../adapters/discord/index.js').then(({ DiscordAdapter }) => {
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
    profile: { get: async (...input) => (await discord()).profile.get(...input) },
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
  let telegramOwner: import('../adapters/telegram/index.js').TelegramAdapter | undefined
  let telegramLoading: Promise<import('../adapters/telegram/index.js').TelegramAdapter> | undefined
  let telegramClosed = false
  const telegram = () => telegramLoading ??= import('../adapters/telegram/index.js').then(({ TelegramAdapter }) => {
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
  let slackOwner: import('../adapters/slack/index.js').SlackAdapter | undefined
  let slackClosed = false
  const slack = async () => {
    const { SlackAdapter } = await import('../adapters/slack/index.js')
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

/** Inspect the same lazy descriptors as the connection owner. No enrollment or transport is started. */
export function agentContextCapabilities() {
  return createBuiltinConnectionAdapters().map(adapter => {
    const capabilities: ContextCapability[] = []
    if (adapter.ingress && adapter.transport) capabilities.push('ingress')
    if (adapter.publication) capabilities.push('publish')
    if (adapter.roomDiscovery) capabilities.push('rooms')
    if (adapter.api) capabilities.push('api')
    return { adapterId: adapter.adapterId, identity: 'agent' as const, capabilities }
  })
}

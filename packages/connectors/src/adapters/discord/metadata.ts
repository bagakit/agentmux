import { parseChannelConversationProfileObservation, type ChannelConversationProfileObservation, type ChannelMetadataSubject, type ConnectionConfig } from '@agentmux/core/connections'
import type { ChannelProfileAdapter } from '../../channel-profile-adapter.js'
import type { ChannelStoragePort } from '../../channel-storage.js'
import type { DiscordClients } from './client.js'
import { discordId } from './protocol.js'
import { CDN } from '@discordjs/rest'
import { createDiscordMetadataCache, discordMetadataKey } from './metadata-cache.js'

export type DiscordConversationProfile = { id: string; type?: number; name?: string | null; icon?: string | null }
const cdn = new CDN()
export function observeDiscordConversation(input: { config: ConnectionConfig; storage: ChannelStoragePort }, channel: DiscordConversationProfile, expectedRevision?: string | null): ChannelConversationProfileObservation {
  const id = discordId(channel.id), now = Date.now()
  const storageKey = discordMetadataKey({ kind: 'conversation', externalConversationId: id }), row = input.storage.get(storageKey)
  const previous = row?.value.kind === 'json' ? parseChannelConversationProfileObservation(row.value.value) : null
  // Only a group DM owns channel.icon. A guild icon is a different subject.
  let avatarUrl: string | null | undefined
  if (channel.type !== undefined && channel.type !== 3 || channel.icon === null) avatarUrl = null
  else if (channel.type === 3 && channel.icon !== undefined) {
    if (!/^[a-zA-Z0-9_]+$/u.test(channel.icon)) throw Error('The native group DM icon is unconfirmed')
    avatarUrl = cdn.channelIcon(id, channel.icon, { extension: 'png', size: 128 })
  }
  const retainedName = channel.name === undefined && previous?.profile?.name, retainedAvatar = avatarUrl === undefined && previous?.profile?.avatarUrl
  const observedAt = retainedName || retainedAvatar ? previous!.profile!.observedAt : now
  const observation = parseChannelConversationProfileObservation({ application: input.config.application, externalConversationId: id,
    state: 'observed', freshness: now - observedAt < 5 * 60_000 ? 'current' : 'stale', profile: { ...(channel.name || retainedName ? { name: channel.name || retainedName } : {}), ...(avatarUrl || retainedAvatar ? { avatarUrl: avatarUrl || retainedAvatar } : {}), observedAt }, checkedAt: now })
  input.storage.put({ key: storageKey, expectedRevision: expectedRevision === undefined ? input.storage.get(storageKey)?.revision ?? null : expectedRevision, value: { kind: 'json', value: observation } })
  return observation
}

export function createDiscordMetadata(clients: DiscordClients): Pick<ChannelProfileAdapter, 'getMetadata' | 'listMetadata' | 'clearMetadata' | 'refreshConversation'> {
  const cache = createDiscordMetadataCache(), getMetadata = cache.getMetadata
  return { ...cache, async refreshConversation(input, credential, signal) {
      const subject: ChannelMetadataSubject = { kind: 'conversation', externalConversationId: discordId(input.externalConversationId) }, original = input.storage.get(discordMetadataKey(subject))
      const cached = getMetadata({ ...input, subject }).observation as ChannelConversationProfileObservation
      let observation: ChannelConversationProfileObservation
      try {
        await clients.identity(input.config, credential, signal)
        const channel = await clients.rest(input.config, credential).get(`/channels/${input.externalConversationId}`, { signal }) as DiscordConversationProfile
        if (channel.id !== input.externalConversationId) throw Error('The original native channel changed')
        signal.throwIfAborted()
        return observeDiscordConversation(input, channel, original?.revision ?? null)
      } catch {
        observation = { ...cached, state: 'unavailable', checkedAt: Date.now(), freshness: cached.profile ? 'stale' : 'unknown', reason: 'source-unconfirmed' }
      }
      if (!signal.aborted) try { input.storage.put({ key: discordMetadataKey(subject), expectedRevision: original?.revision ?? null, value: { kind: 'json', value: observation } }) }
      catch { return getMetadata({ ...input, subject }).observation as ChannelConversationProfileObservation }
      return observation
    }
  }
}

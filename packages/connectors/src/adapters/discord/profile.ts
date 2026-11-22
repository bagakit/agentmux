import { parseChannelActorProfileObservation, type ChannelActorProfileObservation, type ConnectionActor } from '@agentmux/core/connections'
import type { APIUser } from 'discord-api-types/v10'
import type { ChannelProfileAdapter } from '../../channel-profile-adapter.js'
import type { ChannelStoragePort } from '../../channel-storage.js'
import { discordAvatar, discordId } from './protocol.js'
import { createDiscordMetadata } from './metadata.js'
import type { DiscordClients } from './client.js'
import { discordActorKey, readDiscordActor } from './metadata-cache.js'

export function observeDiscordActor(storage: ChannelStoragePort, actor: ConnectionActor, user: APIUser, expectedRevision?: string | null): ChannelActorProfileObservation {
  if (discordId(user.id) !== actor.userId || actor.idType !== 'snowflake') throw Error('The native user does not match the original actor')
  const old = storage.get(discordActorKey(actor))
  const previous = readDiscordActor({ actor, storage }).profile
  const now = Date.now(), avatarUrl = discordAvatar(user), retainedAvatar = user.avatar === undefined && previous?.avatarUrl
  const observedAt = retainedAvatar ? previous!.observedAt : now
  const observation = parseChannelActorProfileObservation({ actor, state: 'observed', checkedAt: now, freshness: now - observedAt < 5 * 60_000 ? 'current' : 'stale',
    profile: { name: user.global_name || user.username, ...(avatarUrl || retainedAvatar ? { avatarUrl: avatarUrl || retainedAvatar } : {}), observedAt } })
  storage.put({ key: discordActorKey(actor), value: { kind: 'json', value: observation }, expectedRevision: expectedRevision === undefined ? old?.revision ?? null : expectedRevision })
  return observation
}
export function createDiscordProfiles(clients: DiscordClients): ChannelProfileAdapter {
  const adapter: ChannelProfileAdapter = { readActor: readDiscordActor, async refreshActor(input, credential, signal) {
    const cached = readDiscordActor(input), original = input.storage.get(discordActorKey(input.actor))
    let observation: ChannelActorProfileObservation
    try {
      if (input.actor.idType !== 'snowflake' || (input.actor.application.domain !== input.config.application.domain || input.actor.application.appId !== input.config.application.appId)) return { ...cached, state: 'unavailable', checkedAt: Date.now(), freshness: cached.profile ? 'stale' : 'unknown', reason: 'unsupported-actor' }
      await clients.identity(input.config, credential, signal)
      const user = await clients.rest(input.config, credential).get(`/users/${discordId(input.actor.userId)}`, { signal }) as APIUser
      signal.throwIfAborted()
      return observeDiscordActor(input.storage, input.actor, user, original?.revision ?? null)
    } catch { observation = { ...cached, state: 'unavailable', checkedAt: Date.now(), freshness: cached.profile ? 'stale' : 'unknown', reason: 'source-unconfirmed' } }
    if (!signal.aborted) try { input.storage.put({ key: discordActorKey(input.actor), value: { kind: 'json', value: observation }, expectedRevision: original?.revision ?? null }) }
    catch { return readDiscordActor(input) }
    return observation
  } }
  return Object.assign(adapter, createDiscordMetadata(clients))
}

import { parseChannelActorProfileObservation, type ChannelActorProfileObservation, type ConnectionActor } from '@agentmux/core/connections'
import type { APIUser } from 'discord-api-types/v10'
import type { ChannelProfileAdapter, ProfileTrigger } from '../../channel-profile-adapter.js'
import type { ChannelStoragePort } from '../../channel-storage.js'
import { discordAvatar, discordId } from './protocol.js'
import { createDiscordMetadata } from './metadata.js'
import type { DiscordClients } from './client.js'
import { actorProfileKey, PROFILE_FRESH_MS, readActor, writeActorProfile } from '../../channel-profile-cache.js'

export function observeDiscordActor(storage: ChannelStoragePort, actor: ConnectionActor, user: APIUser, trigger: ProfileTrigger, expectedRevision?: string | null): ChannelActorProfileObservation {
  if (discordId(user.id) !== actor.userId || actor.idType !== 'snowflake') throw Error('The native user does not match the original actor')
  const revision = expectedRevision === undefined ? storage.get(actorProfileKey(actor))?.revision ?? null : expectedRevision
  const previous = readActor({ actor, storage }).profile
  const now = Date.now(), avatarUrl = discordAvatar(user), retainedAvatar = user.avatar === undefined && previous?.avatarUrl
  const observedAt = retainedAvatar ? previous!.observedAt : now
  const observation = parseChannelActorProfileObservation({ actor, state: 'observed', checkedAt: now, freshness: now - observedAt < PROFILE_FRESH_MS ? 'current' : 'stale',
    profile: { name: user.global_name || user.username, ...(avatarUrl || retainedAvatar ? { avatarUrl: avatarUrl || retainedAvatar } : {}), observedAt } })
  writeActorProfile(storage, observation, revision, trigger, { name: true, avatar: !!avatarUrl })
  return observation
}
export function createDiscordProfiles(clients: DiscordClients): ChannelProfileAdapter {
  const adapter: ChannelProfileAdapter = { readActor, async refreshActor(input, credential, signal) {
    const cached = readActor(input), original = input.storage.get(actorProfileKey(input.actor))
    let observation: ChannelActorProfileObservation
    try {
      if (input.actor.idType !== 'snowflake' || (input.actor.application.domain !== input.config.application.domain || input.actor.application.appId !== input.config.application.appId)) return { ...cached, state: 'unavailable', checkedAt: Date.now(), freshness: cached.profile ? 'stale' : 'unknown', reason: 'unsupported-actor' }
      await clients.identity(input.config, credential, signal)
      const user = await clients.rest(input.config, credential).get(`/users/${discordId(input.actor.userId)}`, { signal }) as APIUser
      signal.throwIfAborted()
      return observeDiscordActor(input.storage, input.actor, user, input.trigger ?? { kind: 'refresh' }, original?.revision ?? null)
    } catch { observation = { ...cached, state: 'unavailable', checkedAt: Date.now(), freshness: cached.profile ? 'stale' : 'unknown', reason: 'source-unconfirmed' } }
    if (!signal.aborted) try { writeActorProfile(input.storage, observation, original?.revision ?? null, input.trigger) }
    catch { return readActor(input) }
    return observation
  } }
  return Object.assign(adapter, createDiscordMetadata(clients))
}

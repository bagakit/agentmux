import { AgentMuxError } from '@agentmux/core'
import { channelActorKey, parseChannelActorProfileObservation, parseChannelConversationProfileObservation, parseChannelMetadataEntry, type ChannelActorProfileObservation, type ChannelMetadataSubject, type ConnectionActor, type ConnectionConfig } from '@agentmux/core/connections'
import type { ChannelActorProfileRead, ChannelProfileAdapter } from '../../channel-profile-adapter.js'
import type { ChannelStoragePort } from '../../channel-storage.js'

export const discordActorKey = (actor: ConnectionActor) => 'actor-profile:' + channelActorKey(actor)
export const discordMetadataKey = (subject: ChannelMetadataSubject) => subject.kind === 'actor' ? discordActorKey(subject.actor) : 'conversation-profile:' + JSON.stringify(subject.externalConversationId)
type Read = { config: ConnectionConfig; subject: ChannelMetadataSubject; storage: ChannelStoragePort }

const missing = (actor: ConnectionActor): ChannelActorProfileObservation => ({ actor, state: 'unknown', profile: null, checkedAt: Date.now(), freshness: 'unknown', reason: 'not-observed' })
export function readDiscordActor(input: ChannelActorProfileRead): ChannelActorProfileObservation {
  const row = input.storage.get(discordActorKey(input.actor))
  if (!row) return missing(input.actor)
  if (row.value.kind !== 'json') throw Error('The original Discord profile is not metadata')
  const observation = parseChannelActorProfileObservation(row.value.value)
  if (channelActorKey(observation.actor) !== channelActorKey(input.actor)) throw Error('The original Discord profile belongs to another actor')
  // Gateway user observations and explicit refresh update this native cache. Age alone does not certify current data.
  return { ...observation, freshness: observation.profile ? observation.state === 'observed' && Date.now() - observation.profile.observedAt < 5 * 60_000 ? 'current' : 'stale' : 'unknown' }
}

export function createDiscordMetadataCache() {
  const getMetadata = (input: Read) => {
    const row = input.storage.get(discordMetadataKey(input.subject))
    const observation = input.subject.kind === 'actor' ? readDiscordActor({ actor: input.subject.actor, storage: input.storage }) : !row
      ? { application: input.config.application, externalConversationId: input.subject.externalConversationId, state: 'unknown', profile: null, checkedAt: Date.now(), freshness: 'unknown', reason: 'not-observed' }
      : row.value.kind === 'json' ? (() => { const original = parseChannelConversationProfileObservation(row.value.value); return { ...original, freshness: original.profile ? original.state === 'observed' && Date.now() - original.profile.observedAt < 5 * 60_000 ? 'current' : 'stale' : 'unknown' } })() : (() => { throw Error('The original channel profile is not metadata') })()
    return parseChannelMetadataEntry({ subject: input.subject, observation, cacheRevision: row?.revision ?? null }, input.config.application)
  }
  return {
    getMetadata,
    listMetadata(input) {
      const page = input.storage.list({ prefix: input.kind + '-profile:', limit: input.limit, ...(input.cursor ? { after: input.cursor } : {}) })
      return { entries: page.entries.map(entry => {
        const row = input.storage.get(entry.key)
        if (row?.value.kind !== 'json') throw Error('The original metadata is unavailable')
        const subject: ChannelMetadataSubject = input.kind === 'actor' ? { kind: 'actor', actor: parseChannelActorProfileObservation(row.value.value).actor }
          : { kind: 'conversation', externalConversationId: parseChannelConversationProfileObservation(row.value.value).externalConversationId }
        if (discordMetadataKey(subject) !== entry.key) throw Error('The original metadata subject changed')
        return getMetadata({ ...input, subject })
      }), next: page.next }
    },
    clearMetadata(input) {
      const storageKey = discordMetadataKey(input.subject), row = input.storage.get(storageKey)
      if (!row) return false
      if (input.expectedCacheRevision === null) throw new AgentMuxError('The exact metadata changed. Read its original revision before clearing.', 'CHANNEL_STORAGE_CONFLICT')
      return input.storage.delete({ key: storageKey, expectedRevision: input.expectedCacheRevision })
    }
  } satisfies Pick<ChannelProfileAdapter, 'getMetadata' | 'listMetadata' | 'clearMetadata'>
}

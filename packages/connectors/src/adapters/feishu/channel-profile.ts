import type { Client } from '@larksuiteoapi/node-sdk'
import { sameConnectionApplication, parseChannelActorProfileObservation, parseChannelConversationProfileObservation,
  type ChannelActorProfileObservation, type ConnectionConfig, type ChannelMetadataSubject, type ChannelConversationProfileObservation } from '@agentmux/core/connections'
import type { ChannelProfileAdapter } from '../../channel-profile-adapter.js'
import { actorProfileKey, conversationKey, profileKey, profileCache, PROFILE_FRESH_MS, readActor, writeActorProfile } from '../../channel-profile-cache.js'
import type { RoomProfileObservation } from '../../room-discovery-adapter.js'

// This exact SDK request can fail either as a transport rejection or as a normal
// platform response. Never classify a token exchange or carry raw errors past HTTP.
export type ContactLookup = { path: string; failure?: 'access-denied' | 'rate-limited' | 'timed-out' | undefined }
export function contactFailure(error: unknown): ContactLookup['failure'] {
  const e = error as { code?: unknown; response?: { status?: unknown; data?: { code?: unknown } } } | null
  if (e?.response?.status === 400 && e.response.data?.code === 41050) return 'access-denied'
  if (e?.response?.status === 429) return 'rate-limited'
  if (e?.code === 'ETIMEDOUT' || e?.code === 'ECONNABORTED') return 'timed-out'
}
type WithClient = <T>(config: ConnectionConfig, credential: string, call: (client: Client) => Promise<T>, signal?: AbortSignal, contact?: ContactLookup) => Promise<T>

/** The native response may omit fields. Retained fields keep their earlier confirmation time. */
function conversationObservation(config: ConnectionConfig, id: string, native: { name?: unknown; avatar?: unknown }, previous: ChannelConversationProfileObservation | null): ChannelConversationProfileObservation {
  const now = Date.now(), name = typeof native.name === 'string' && native.name ? native.name : undefined
  const avatarUrl = typeof native.avatar === 'string' && native.avatar ? native.avatar : undefined
  if (!name && !avatarUrl) throw Error('No native group profile was observed')
  const retained = (!name && previous?.profile?.name) || (!avatarUrl && previous?.profile?.avatarUrl)
  const observedAt = retained ? previous!.profile!.observedAt : now
  return parseChannelConversationProfileObservation({ application: config.application, externalConversationId: id, state: 'observed', checkedAt: now,
    freshness: now - observedAt < PROFILE_FRESH_MS ? 'current' : 'stale', profile: { ...previous?.profile,
      ...(name ? { name } : {}), ...(avatarUrl ? { avatarUrl } : {}), observedAt } })
}

/** Capture only an already-known target; catalog subjects are discovered by their response. */
export function observeFeishuRoomProfiles(input: { config: ConnectionConfig; externalConversationId?: string; metadata?: RoomProfileObservation }): (id: string, native: { name?: unknown; avatar?: unknown }) => void {
  const metadata = input.metadata
  if (!metadata) return () => {}
  let expectedRevision: string | null | undefined
  try { if (input.externalConversationId) expectedRevision = metadata.storage.get(conversationKey(input.externalConversationId))?.revision ?? null }
  catch { return () => {} }
  return (id, native) => {
    try {
      if (!metadata.current() || input.externalConversationId && id !== input.externalConversationId) return
      const key = conversationKey(id), row = metadata.storage.get(key)
      if (expectedRevision !== undefined && (row?.revision ?? null) !== expectedRevision) return
      const previous = row?.value.kind === 'json' ? parseChannelConversationProfileObservation(row.value.value) : null
      if (previous && (previous.externalConversationId !== id || previous.application.domain !== input.config.application.domain || previous.application.appId !== input.config.application.appId)) return
      if (expectedRevision === undefined && previous && previous.checkedAt >= metadata.startedAt) return
      const observation = conversationObservation(input.config, id, native, previous)
      metadata.storage.put({ key, expectedRevision: row?.revision ?? null, value: { kind: 'json', value: observation } })
      metadata.changed({ kind: 'conversation', externalConversationId: id })
    } catch { /* Optional profile observation never rejects a native room read. */ }
  }
}

/** Exact contact.user observation through the same authenticated official SDK as native intake. */
export function createFeishuChannelProfiles(withClient: WithClient): ChannelProfileAdapter {
  const adapter: ChannelProfileAdapter = {
    readActor,
    async refreshActor(input, credential, signal) {
      const original = input.storage.get(actorProfileKey(input.actor)), cached = readActor(input)
      const failure = (reason: NonNullable<ChannelActorProfileObservation['reason']>): ChannelActorProfileObservation => ({ ...cached, state: 'unavailable', checkedAt: Date.now(), freshness: cached.profile ? 'stale' : 'unknown', reason })
      let observation: ChannelActorProfileObservation
      let fields: { name: boolean; avatar: boolean } | undefined
      const idType = input.actor.idType, userId = encodeURIComponent(input.actor.userId)
      const contact: ContactLookup = { path: '/contact/v3/users/' + userId }
      if (!['open_id', 'user_id', 'union_id'].includes(idType)) observation = failure('unsupported-actor')
      else if (!sameConnectionApplication(input.actor.application, input.config.application)) observation = failure('source-unconfirmed')
      else try {
        const response = await withClient(input.config, credential, client => client.contact.user.get({ path: { user_id: userId }, params: { user_id_type: idType as 'open_id' | 'user_id' | 'union_id' } }), signal, contact)
        signal.throwIfAborted()
        if (response.code === 41050) observation = failure('access-denied')
        else if (response.code !== 0 || !response.data?.user) observation = failure('source-unconfirmed')
        else {
          const user = response.data.user
          const returnedId = user[idType as 'open_id' | 'user_id' | 'union_id']
          if (!returnedId) observation = failure('source-unconfirmed')
          else if (returnedId !== input.actor.userId) observation = failure('identity-mismatch')
          else if (!user.name && !user.avatar?.avatar_240) observation = failure('not-visible')
          else {
            const now = Date.now(), avatarUrl = user.avatar?.avatar_240
            const retained = !user.name && cached.profile?.name || !avatarUrl && cached.profile?.avatarUrl
            const observedAt = retained ? cached.profile!.observedAt : now
            observation = parseChannelActorProfileObservation({ actor: input.actor, state: 'observed', checkedAt: now, freshness: now - observedAt < PROFILE_FRESH_MS ? 'current' : 'stale', profile: {
              ...cached.profile, ...(user.name ? { name: user.name } : {}), ...(avatarUrl ? { avatarUrl } : {}), observedAt
            } })
            fields = { name: !!user.name, avatar: !!avatarUrl }
          }
        }
      } catch { observation = failure(contact.failure ?? 'source-unconfirmed') }
      if (signal.aborted) return observation
      try { writeActorProfile(input.storage, observation, original?.revision ?? null, input.trigger, fields); return observation }
      catch {
        // Another original refresh or clear owns a changed revision. Do not overwrite it.
        const current = readActor(input)
        return current.profile ? current : { ...observation, state: 'unavailable', freshness: observation.profile ? 'stale' : 'unknown', reason: 'storage-unconfirmed' }
      }
    }
  }
  return {
    ...adapter, ...profileCache,
    async refreshConversation(input, credential, signal) {
      const subject: ChannelMetadataSubject = { kind: 'conversation', externalConversationId: input.externalConversationId }, key = profileKey(subject)
      const original = input.storage.get(key), cached = profileCache.getMetadata({ ...input, subject }).observation as ChannelConversationProfileObservation
      const failure = (): ChannelConversationProfileObservation => ({ ...cached, state: 'unavailable', checkedAt: Date.now(), freshness: cached.profile ? 'stale' : 'unknown', reason: 'source-unconfirmed' })
      let observation: ChannelConversationProfileObservation
      try {
        const response = await withClient(input.config, credential, client => client.im.chat.get({ path: { chat_id: encodeURIComponent(input.externalConversationId) }, params: { user_id_type: 'open_id' } }), signal)
        signal.throwIfAborted()
        if (response.code !== 0 || !response.data || typeof response.data.name !== 'string') observation = failure()
        else {
          observation = conversationObservation(input.config, input.externalConversationId, response.data, cached)
        }
      } catch { observation = failure() }
      if (!signal.aborted) {
        try { input.storage.put({ key, expectedRevision: original?.revision ?? null, value: { kind: 'json', value: observation } }) }
        catch { return profileCache.getMetadata({ ...input, subject }).observation as ChannelConversationProfileObservation }
      }
      return observation
    }
  }
}

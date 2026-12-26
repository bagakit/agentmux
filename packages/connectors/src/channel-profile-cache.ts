import { AgentMuxError } from '@agentmux/core'
import {
  channelActorKey, parseChannelActorProfileObservation, parseChannelConversationProfileObservation,
  parseChannelMetadataEntry, parseChannelProfileTrace, type ChannelActorProfileObservation,
  type ChannelMetadataEntry, type ChannelMetadataSubject, type ChannelProfileTrace, type ConnectionActor, type ConnectionConfig
} from '@agentmux/core/connections'
import type { ChannelActorProfileRead, ChannelProfileAdapter, ProfileTrigger } from './channel-profile-adapter.js'
import type { ChannelStoragePort, ChannelStorageRecord } from './channel-storage.js'

export const PROFILE_FRESH_MS = 5 * 60_000
export const actorProfileKey = (actor: ConnectionActor) => 'actor-profile:' + channelActorKey(actor)
export const conversationKey = (id: string) => 'conversation-profile:' + JSON.stringify(id)
export const profileKey = (subject: ChannelMetadataSubject) => subject.kind === 'actor' ? actorProfileKey(subject.actor) : conversationKey(subject.externalConversationId)
const sourceKey = (actor: ConnectionActor) => 'actor-source:' + channelActorKey(actor)
type Read = { config: ConnectionConfig; subject: ChannelMetadataSubject; storage: ChannelStoragePort }

function json(row: ChannelStorageRecord) {
  if (row.value.kind !== 'json') throw Error('The original profile is not metadata')
  return row.value.value
}
function freshness(value: { state: string; profile: { observedAt: number } | null }) {
  return !value.profile ? 'unknown' : value.state === 'observed' && Date.now() - value.profile.observedAt < PROFILE_FRESH_MS ? 'current' : 'stale'
}
function actorObservation(actor: ConnectionActor, row: ChannelStorageRecord | null): ChannelActorProfileObservation {
  if (!row) return { actor, state: 'unknown', profile: null, checkedAt: Date.now(), freshness: 'unknown', reason: 'not-observed' }
  const observed = parseChannelActorProfileObservation(json(row))
  if (channelActorKey(observed.actor) !== channelActorKey(actor)) throw Error('The original profile belongs to another actor')
  if (observed.profile && !observed.profile.name && !observed.profile.avatarUrl) return { ...observed, state: 'unavailable', profile: null, freshness: 'unknown', reason: 'not-visible' }
  return { ...observed, freshness: freshness(observed) }
}
export function readActor(input: ChannelActorProfileRead) {
  return actorObservation(input.actor, input.storage.get(actorProfileKey(input.actor)))
}

// Keep the existing observation readable by older hosts. A missing, damaged or interrupted
// auxiliary write can only lose attribution. It can never attach old evidence to a new profile.
function traceAt(row: ChannelStorageRecord | null, revision: string | null): ChannelProfileTrace | null {
  if (!row || !revision) return null
  try {
    const value = json(row) as { revision: unknown; trace: unknown }
    return value.revision === revision ? parseChannelProfileTrace(value.trace) : null
  } catch { return null }
}
export function readProfileSource(storage: ChannelStoragePort, entry: ChannelMetadataEntry) {
  if (entry.subject.kind !== 'actor' || !entry.cacheRevision) return null
  try {
    const trace = traceAt(storage.get(sourceKey(entry.subject.actor)), entry.cacheRevision)
    if (!trace || trace.latest.at !== entry.observation.checkedAt ||
        (trace.name && !entry.observation.profile?.name) || (trace.avatar && !entry.observation.profile?.avatarUrl)) return null
    return trace
  } catch { return null }
}

export function writeActorProfile(storage: ChannelStoragePort, observation: ChannelActorProfileObservation,
  expectedRevision: string | null, trigger: ProfileTrigger = { kind: 'refresh' }, fields?: { name: boolean; avatar: boolean }) {
  const { actor, profile, checkedAt } = observation
  const { revision } = storage.put({ key: actorProfileKey(actor), expectedRevision, value: { kind: 'json', value: observation } })
  try {
    const key = sourceKey(actor), row = storage.get(key), previous = traceAt(row, expectedRevision)
    const latest = { ...trigger, at: checkedAt }
    const first = expectedRevision === null ? latest : previous?.first
    const name = profile?.name && (fields?.name ? latest : previous?.name)
    const avatar = profile?.avatarUrl && (fields?.avatar ? latest : previous?.avatar)
    const trace: ChannelProfileTrace = { latest, ...(first && { first }), ...(name && { name }), ...(avatar && { avatar }) }
    storage.put({ key, expectedRevision: row?.revision ?? null, value: { kind: 'json', value: { revision, trace } } })
  } catch { /* The profile itself has already been committed. */ }
}

function entryFor({ subject, config }: Read, row: ChannelStorageRecord | null) {
  const observation = subject.kind === 'actor' ? actorObservation(subject.actor, row)
    : row ? parseChannelConversationProfileObservation(json(row))
    : { application: config.application, externalConversationId: subject.externalConversationId, state: 'unknown', profile: null, checkedAt: Date.now(), reason: 'not-observed' }
  return parseChannelMetadataEntry({ subject, observation: { ...observation, freshness: freshness(observation) }, cacheRevision: row?.revision ?? null }, config.application)
}

export const profileCache = {
  getMetadata(input: Read) {
    return entryFor(input, input.storage.get(profileKey(input.subject)))
  },
  listMetadata(input) {
    const page = input.storage.list({ prefix: input.kind + '-profile:', limit: input.limit, ...(input.cursor ? { after: input.cursor } : {}) })
    return { entries: page.entries.map(entry => {
      const row = input.storage.get(entry.key)
      if (!row) throw Error('The original metadata is unavailable')
      const subject: ChannelMetadataSubject = input.kind === 'actor' ? { kind: 'actor', actor: parseChannelActorProfileObservation(json(row)).actor }
        : { kind: 'conversation', externalConversationId: parseChannelConversationProfileObservation(json(row)).externalConversationId }
      if (profileKey(subject) !== entry.key) throw Error('The original metadata subject changed')
      return entryFor({ ...input, subject }, row)
    }), next: page.next }
  },
  clearMetadata({ subject, storage, expectedCacheRevision }) {
    const key = profileKey(subject)
    if (!storage.get(key)) return false
    if (expectedCacheRevision === null) throw new AgentMuxError('The exact metadata changed. Read its original revision before clearing.', 'CHANNEL_STORAGE_CONFLICT')
    const cleared = storage.delete({ key, expectedRevision: expectedCacheRevision })
    if (cleared && subject.kind === 'actor') {
      try {
        const row = storage.get(sourceKey(subject.actor))
        if (row && !storage.get(key)) storage.delete({ key: row.key, expectedRevision: row.revision })
      } catch { /* Detached evidence cannot be read without the original profile revision. */ }
    }
    return cleared
  }
} satisfies Pick<ChannelProfileAdapter, 'getMetadata' | 'listMetadata' | 'clearMetadata'>

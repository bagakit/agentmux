import { readProfileSource } from './channel-profile-cache.js'
import { senderLookup } from './ingress-senders.js'
import { deferAutomaticProfileLookup, sameConnectionApplication, type ChannelMetadataEntry, type ChannelMemberActivity } from '@agentmux/core/connections'
import { AgentMuxError } from '@agentmux/core'
import { parseChannelMetadataParams, parseChannelMetadataResult, type ChannelMetadataPort, type ChannelMetadataGetInput, type ChannelMetadataListInput, type ChannelMetadataSubject, type ChannelMetadataChange } from '@agentmux/core/connections'
import type { ChannelStoragePort } from './channel-storage.js'
import type { ConnectionHost, SecretPort } from './connection-host.js'

// Only the operator's current page needs sender evidence. A lookup miss without a
// confirmed source cannot establish why a legacy row was created.
function withActivity(database: ConnectionHost['database'], connectionId: string, storage: ChannelStoragePort, entries: ChannelMetadataEntry[]) {
  const hasMessage = senderLookup(database, connectionId)
  function activity(entry: ChannelMetadataEntry): ChannelMemberActivity {
    if (entry.subject.kind !== 'actor') return 'unknown'
    const sent = hasMessage(entry.subject.actor)
    if (sent === null) return 'unknown'
    if (sent) return 'message'
    const trace = readProfileSource(storage, entry)
    if (!trace?.first) return 'unknown'
    const origins = [trace.first, trace.latest, trace.name, trace.avatar]
    if (origins.some(origin => origin?.kind === 'incoming-message')) return 'unknown'
    if (origins.some(origin => origin?.kind === 'incoming-action')) return 'action'
    return 'lookup'
  }
  return entries.map(entry => ({ ...entry, activity: activity(entry) }))
}

/** Typed metadata management over adapter-owned keys. It cannot enumerate or clear retained effect resources. */
export function createChannelMetadata(connections: Pick<ConnectionHost, 'database' | 'readConfiguration' | 'registeredAdapter' | 'channelStorage' | 'onChannelMetadataChanged' | 'refreshChannelActor'>, secrets: SecretPort, signal: AbortSignal, changed: (change: ChannelMetadataChange) => void): ChannelMetadataPort {
  function target(input: { connectionId: string; expectedConnectionRevision?: number; subject?: ChannelMetadataSubject }) {
    const current = connections.readConfiguration(input.connectionId)
    if (!current || signal.aborted) throw new AgentMuxError('The original Channel metadata owner is unavailable. Existing input remains available.', 'CHANNEL_METADATA_UNAVAILABLE')
    if (input.expectedConnectionRevision !== undefined && current.revision !== input.expectedConnectionRevision) throw new AgentMuxError('Read the current original Connection before changing its metadata cache.', 'CONNECTION_REVISION_CONFLICT')
    if (input.subject?.kind === 'actor' && (!sameConnectionApplication(input.subject.actor.application, current.config.application))) throw new AgentMuxError('This actor belongs to another original application.', 'INVALID_CHANNEL_METADATA')
    const adapter = connections.registeredAdapter(current.config.adapterId)?.channelProfiles
    if (!adapter?.getMetadata) throw new AgentMuxError('The original adapter does not expose typed metadata management.', 'CHANNEL_METADATA_UNAVAILABLE')
    return { current, adapter, storage: connections.channelStorage(current.config) }
  }
  function read(input: ChannelMetadataGetInput) {
    const { current, adapter, storage } = target(input)
    const entry = adapter.getMetadata!({ config: current.config, subject: input.subject, storage })
    return { connectionId: input.connectionId, connectionRevision: current.revision, application: current.config.application, entry,
      ...(input.includeSource && { source: readProfileSource(storage, entry) }) }
  }
  function notify(input: { connectionId: string; subject: ChannelMetadataSubject }) {
    const current = connections.readConfiguration(input.connectionId)
    if (current) changed({ connectionId: input.connectionId, application: current.config.application, subject: input.subject })
  }
  return {
    watch: async (listener, ended, context) => {
      await context?.assertCurrent?.()
      context?.signal?.throwIfAborted(); signal.throwIfAborted()
      let closed = false
      const release = connections.onChannelMetadataChanged(change => { if (!closed) listener(change) })
      const dispose = () => {
        if (closed) return
        closed = true; release()
        signal.removeEventListener('abort', ownerClosed)
        context?.signal?.removeEventListener('abort', dispose)
      }
      const ownerClosed = () => { dispose(); ended(new AgentMuxError('The original Channel metadata owner closed. Saved profiles and Agents are retained.', 'CHANNEL_METADATA_UNAVAILABLE')) }
      signal.addEventListener('abort', ownerClosed, { once: true })
      context?.signal?.addEventListener('abort', dispose, { once: true })
      if (signal.aborted || context?.signal?.aborted) dispose()
      return { dispose }
    },
    get: async (value, context) => {
      const input = parseChannelMetadataParams('connection.metadata.get', value)
      await context?.assertCurrent?.()
      return parseChannelMetadataResult('connection.metadata.get', read(input), input)
    },
    list: async (value, context) => {
      const input: ChannelMetadataListInput = parseChannelMetadataParams('connection.metadata.ls', value)
      await context?.assertCurrent?.()
      const { current, adapter, storage } = target(input)
      if (!adapter.listMetadata) throw new AgentMuxError('The exact Channel cannot list metadata.', 'CHANNEL_METADATA_UNAVAILABLE')
      const result = adapter.listMetadata({ config: current.config, kind: input.kind, limit: input.limit ?? 30, ...(input.cursor ? { cursor: input.cursor } : {}), storage })
      return parseChannelMetadataResult('connection.metadata.ls', { connectionId: input.connectionId, connectionRevision: current.revision, application: current.config.application, ...result,
        ...(input.includeActivity && { entries: withActivity(connections.database, input.connectionId, storage, result.entries) }) }, input)
    },
    refresh: async (value, context) => {
      const input = parseChannelMetadataParams('connection.metadata.refresh', value)
      await context?.assertCurrent?.()
      const { current, adapter, storage } = target(input)
      if (input.mode === 'on-demand' && input.subject.kind === 'actor') {
        const cached = adapter.readActor({ storage, actor: input.subject.actor })
        if (deferAutomaticProfileLookup(cached) || (cached.freshness === 'current' && cached.profile?.name && cached.profile.avatarUrl))
          return read(input)
      }
      let credential: string | null
      try { credential = await secrets.resolve(current.config.credentialRef) } catch { credential = null }
      if (!credential) throw new AgentMuxError('The original Channel credential is unavailable. Confirmed local metadata and input remain available.', 'CHANNEL_METADATA_CREDENTIAL_UNAVAILABLE')
      await context?.assertCurrent?.(); target(input)
      const requestSignal = context?.signal ? AbortSignal.any([signal, context.signal]) : signal
      if (input.subject.kind === 'actor') {
        await connections.refreshChannelActor(current, input.subject.actor, { kind: input.mode ?? 'refresh' }, { credential, signal: requestSignal })
      } else {
        if (!adapter.refreshConversation) throw new AgentMuxError('The exact Channel cannot refresh conversation metadata.', 'CHANNEL_METADATA_UNAVAILABLE')
        await adapter.refreshConversation({ config: current.config, externalConversationId: input.subject.externalConversationId, storage }, credential, requestSignal)
      }
      await context?.assertCurrent?.(); target(input)
      if (input.subject.kind === 'conversation') notify(input)
      return parseChannelMetadataResult('connection.metadata.refresh', read(input), input)
    },
    clear: async (value, context) => {
      const input = parseChannelMetadataParams('connection.metadata.clear', value)
      await context?.assertCurrent?.()
      const { current, adapter, storage } = target(input)
      if (!adapter.clearMetadata) throw new AgentMuxError('The exact Channel cannot clear metadata.', 'CHANNEL_METADATA_UNAVAILABLE')
      const cleared = adapter.clearMetadata({ config: current.config, subject: input.subject, expectedCacheRevision: input.expectedCacheRevision, storage })
      notify(input)
      return parseChannelMetadataResult('connection.metadata.clear', { ...read(input), cleared }, input)
    }
  }
}

import { AgentMuxError, AgentMuxSpatialStateStore, spatialCatalog, type AgentMuxHeadlessRuntime, type AgentMuxClient } from '@agentmux/core'
import { createHash } from 'node:crypto'
import { displayLabel, type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { createConnectionServices, createPublicationConversationPort, createHostedIngressCorePort, type ConnectionServices, type PublicationSpeakerDetails, type PublicationSpeakerPortrait } from '@agentmux/connectors'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { ConnectionPort } from '@agentmux/core/connections'
import type { MoteChatPort, MoteChatTarget } from '@agentmux/core/mote-chat'
import { createConnectionExternalInputAuthority } from './external-input-authority.js'
import { connectionProxy } from './connection-egress.js'
import { createHostMoteChat } from './mote-chat.js'
import { createCredentialAdministration } from './credential-administration.js'
import { createHostMoteConnections } from './mote-connections.js'
import { createHostMoteAvatarRead } from './mote-avatar-read.js'
import { createMoteChatResources, readMoteResourceConfiguration, readOriginalMoteConfiguration } from './mote-resources.js'
import { homeZoneId } from './mote-model.js'
import { rasterizeStaticAvatar, savedAgentAvatarDrawing } from './static-avatar.js'

type ExecutionClient = AgentMuxClient | AgentMuxHostedClient
type SpeakerAvatar = NonNullable<PublicationSpeakerDetails['avatar']>

function publicationAvatarImage(image: { dataUrl: string; width: number; height: number }): NonNullable<SpeakerAvatar['image']> {
  const dataBase64 = image.dataUrl.slice('data:image/png;base64,'.length), bytes = Buffer.from(dataBase64, 'base64')
  return { dataBase64, byteLength: bytes.length, mimeType: 'image/png', width: image.width, height: image.height,
    sha256: createHash('sha256').update(bytes).digest('hex') }
}

/** Current display affiliation only; it never changes the original Session author or execution. */
function groupSpeakerMote(graph: AgentMuxSpatialGraph, reference: { hostId: string; agentSessionId: string }) {
  const candidates = new Map<string, { spaceId: string; zoneId: string; workspaceId: string }>()
  for (const region of graph.regions) if (region.kind === 'agent' && region.agentSessionId === reference.agentSessionId) {
    const tab = graph.tabs.find(tab => tab.tabId === region.tabId && tab.regionIds.includes(region.regionId))
    const zone = tab && graph.zones.find(zone => zone.zoneId === tab.zoneId && zone.hostId === reference.hostId)
    if (zone) for (const binding of graph.bindings) if (binding.zoneId === zone.zoneId) {
      const space = graph.spaces.find(space => space.spaceId === binding.spaceId && space.kind === 'mote' && space.hostId === reference.hostId)
      const home = space && graph.zones.find(home => home.zoneId === homeZoneId(space.spaceId) && home.kind === 'home' && home.hostId === reference.hostId)
      if (space && home && graph.bindings.some(binding => binding.spaceId === space.spaceId && binding.zoneId === home.zoneId))
        candidates.set(space.spaceId, { spaceId: space.spaceId, zoneId: home.zoneId, workspaceId: home.workspaceId })
    }
  }
  return candidates.size === 1 ? candidates.values().next().value : undefined
}

export type HostConnectionOptions = Pick<Parameters<typeof createConnectionServices>[0], 'directory' | 'adapters' | 'moteChat'> & {
  moteMain?: () => (import('@agentmux/core/mote-dialogue').MoteMainReader & { roles?: ReturnType<typeof import('./mote-main-observation.js').createMoteMainObservation> }) | undefined
  spatial?: AgentMuxSpatialStateStore
  /** Original profile/workspace configuration; read on demand, never a copied Host snapshot. */
  moteConfigurationPath?: string
  /** Original remote execution clients, owned by this Host rather than a GUI window. */
  clients?(hostId?: string): readonly { hostId: string; client: ExecutionClient }[]
}

/** The service is registered before Core starts; its original owner is opened only after Core's lease. */
function servicePort<T extends object>(owner: () => Promise<T>, path: PropertyKey[] = []): T {
  return new Proxy(function () {}, {
    get: (_target, key) => key === 'then' ? undefined : servicePort(owner, [...path, key]),
    apply: async (_target, _this, args) => {
      let target: any = await owner()
      for (const key of path.slice(0, -1)) target = target?.[key]
      const method = target?.[path.at(-1)!]
      if (typeof method !== 'function') throw new AgentMuxError('The original Host connection capability is unavailable. Existing Agents and records are retained.', 'CONTROL_UNAVAILABLE')
      return await method.apply(target, args)
    }
  }) as unknown as T
}

/** One database, ingress authority and publication owner under the original semantic Host. */
export function createHostConnectionOwner(options: HostConnectionOptions) {
  let runtime: AgentMuxHeadlessRuntime | undefined, opened: Promise<ConnectionServices> | undefined, closed = false
  const shutdown = new AbortController()
  const spatial = options.spatial ?? new AgentMuxSpatialStateStore()
  const clients = () => [...(runtime ? [{ hostId: 'local', client: runtime.client }] : []), ...(options.clients?.() ?? [])]
  const authoritySource = (hostId: string, expectedRuntimeId?: string) => {
    if (!runtime || closed) return undefined
    const hostingRuntimeId = runtime.ownerIdentity().runtimeId
    if (expectedRuntimeId) return { hostingRuntimeId, executionRuntimeId: expectedRuntimeId }
    if (hostId === 'local') return { hostingRuntimeId, executionRuntimeId: hostingRuntimeId }
    const exact = options.clients?.().filter(entry => entry.hostId === hostId) ?? []
    const client = exact.length === 1 ? exact[0]!.client : undefined
    const executionRuntimeId = client && 'runtimeOwnerIdentity' in client ? client.runtimeOwnerIdentity()?.runtimeId : undefined
    return executionRuntimeId ? { hostingRuntimeId, executionRuntimeId } : undefined
  }
  const publication = createPublicationConversationPort(clients)
  const resources = options.moteConfigurationPath === undefined ? undefined : createMoteChatResources({
    configuration: resource => readMoteResourceConfiguration(options.moteConfigurationPath!, resource),
    catalog: async () => { const original = await spatial.read(); return original ? spatialCatalog(original.graph) : null }
  })
  const avatars = options.moteConfigurationPath === undefined ? undefined : createHostMoteAvatarRead({ configurationPath: options.moteConfigurationPath })
  const remoteIngress = createHostedIngressCorePort(clients)
  const moteChat = options.moteChat ?? (options.moteConfigurationPath !== undefined ? createHostMoteChat({
    configurationPath: options.moteConfigurationPath, spatial,
    runtime: () => {
      if (!runtime || closed) throw new AgentMuxError('The original Mote Host is unavailable. Existing conversations and saved resources are retained.', 'MOTE_CHAT_HOST_UNAVAILABLE')
      return runtime
    }
  }) : undefined)
  const creatorMain = options.moteMain ? {
    reader: options.moteMain,
    candidates(agent: { hostId: string; agentSessionId: string }) {
      const selection = options.moteMain?.()?.roles?.forAgent(agent)
      return { spaceIds: Array.from(selection?.targets?.values() ?? [], main => main.target.spaceId),
        incomplete: !selection || !!selection.issue }
    },
    async prepare(target: MoteChatTarget, assertCurrent: () => void) {
      if (!runtime || closed) throw new AgentMuxError('The original Mote Host is unavailable.', 'MOTE_CHAT_HOST_UNAVAILABLE')
      await runtime.server.prepareMoteMainForCreator(target, assertCurrent)
    }
  } : undefined
  const services = async () => {
    if (closed || !runtime) throw new AgentMuxError('The original Host connection owner is not available. Original records and healthy Agents are retained.', 'CONTROL_UNAVAILABLE')
    const target = runtime.ownerIdentity()
    return await (opened ??= createConnectionServices({ ...options, connectionProxy, ...(moteChat ? { moteChat: { ...moteChat, replyAtOriginalOwner: hostId => { const exact = clients().filter(entry => entry.hostId === hostId); return !!runtime && !closed && exact.length === 1 && exact[0]!.client === runtime.client }, ...(creatorMain ? { main: creatorMain } : {}) } } : {}),
      bindings: {
        spatial,
        executionRuntimeId: hostId => authoritySource(hostId)?.executionRuntimeId,
        checkpoint: reference => publication.checkpoint(reference, shutdown.signal),
        session: async reference => {
          const matches = clients().filter(entry => entry.hostId === reference.hostId)
          if (matches.length !== 1) return null
          const session = await matches[0]!.client.readAgentSession(reference.agentSessionId)
          return session && session.agentSessionId === reference.agentSessionId && (session.hostId === 'local' || session.hostId === reference.hostId)
            ? { hostId: reference.hostId, agentSessionId: session.agentSessionId } : null
        }
      }, publication,
      speaker: async (reference, signal, mote) => {
        signal.throwIfAborted()
        const matches = clients().filter(entry => entry.hostId === reference.hostId)
        if (matches.length !== 1) return {}
        const client = matches[0]!.client, session = await client.readAgentSession(reference.agentSessionId)
        if (!session || session.agentSessionId !== reference.agentSessionId || session.hostId !== 'local' && session.hostId !== reference.hostId) return {}
        const details: PublicationSpeakerDetails = {}
        let affiliation: ReturnType<typeof groupSpeakerMote>
        try {
          if (reference.hostId === 'local') {
            const original = await spatial.readForLayout(), label = original && displayLabel(original.graph, { kind: 'agent-session', id: session.agentSessionId })
            if (label?.value) { details.name = label.value; details.nameRevision = label.nameRevision }
            if (!mote && original) affiliation = groupSpeakerMote(original.graph, reference)
          } else if ('forwardRpc' in client && client.forwardRpc) {
            const original = await client.forwardRpc('agent.inspect', { target: { kind: 'agent-session', agentSessionId: session.agentSessionId } }, { signal })
            if (original.routeHostId === 'local' && original.session.agentSessionId === session.agentSessionId && original.displayName.availability === 'observed' && original.displayName.override) {
              details.name = original.displayName.override; if (original.displayName.nameRevision !== null) details.nameRevision = original.displayName.nameRevision
            }
          }
        } catch { signal.throwIfAborted() /* Original role remains known without a display label. */ }
        const portrait = async (): Promise<PublicationSpeakerPortrait> => {
          const configurationPath = options.moteConfigurationPath, provider = session.providerId
          let targetMote = mote
          if (!targetMote && affiliation && configurationPath) {
            const { workspace } = await readMoteResourceConfiguration(configurationPath, affiliation)
            if (workspace) targetMote = { spaceId: affiliation.spaceId, zoneId: affiliation.zoneId,
              expectedResource: { hostId: reference.hostId, workspaceId: workspace.id, workspacePath: workspace.path } }
          }
          if (targetMote && resources && avatars) {
            const original = await resources.read(targetMote)
            const target = { workspaceId: original.workspace.id, topicId: original.topic.id, objectKey: targetMote.spaceId }
            const { revision, read } = await avatars.prepare(target)
            return {
              details: { ...(mote ? { name: original.topic.title } : {}), mote: targetMote, avatar: { target, revision, observation: 'unconfirmed' } },
              image: { key: JSON.stringify([target, revision]), async read() {
                try {
                  const avatar = await read()
                  return { target, revision, observation: avatar.image ? 'available' : avatar.source?.state === 'changed' ? 'changed' : 'unavailable',
                    ...(avatar.image ? { image: publicationAvatarImage(avatar.image) } : {}) }
                } catch (error) {
                  signal.throwIfAborted()
                  return { target, revision, observation: 'unavailable', ...(error instanceof AgentMuxError ? { code: error.code } : {}) }
                }
              } },
            }
          }
          if (!provider || reference.hostId !== 'local' || !configurationPath) return { details: { avatar: { observation: 'unconfirmed' } } }
          const artwork = savedAgentAvatarDrawing(await readOriginalMoteConfiguration(configurationPath), provider, session.executorId)
          const { revision } = artwork
          return { details: { avatar: { revision, observation: 'unconfirmed' } }, image: { key: revision, async read() {
            try {
              const image = await rasterizeStaticAvatar(artwork.svg, 64, signal)
              const after = savedAgentAvatarDrawing(await readOriginalMoteConfiguration(configurationPath), provider, session.executorId)
              if (after.revision !== revision) return { revision, observation: 'changed' }
              return { revision, observation: 'available', image: publicationAvatarImage(image) }
            } catch { signal.throwIfAborted(); return { revision, observation: 'unavailable' } }
          } } }
        }
        return { ...details, portrait }
      },
      // Local calls retain the original in-process authority callback, including rejoin.
      // Remote clients preserve the existing public endpoint admission contract.
      ingress: { core: (hostId, executionRuntimeId) => hostId === 'local' ? runtime!.client : remoteIngress(hostId, executionRuntimeId), authoritySource }
    }).then(owner => {
      owner.connections.credential = createCredentialAdministration({ target, secrets: owner.secrets })
      return owner
    }))
  }
  const connections = servicePort<ConnectionPort>(async () => (await services()).connections)
  const moteConnections = options.moteConfigurationPath === undefined ? undefined : createHostMoteConnections({
    configurationPath: options.moteConfigurationPath, spatial,
    connections: servicePort<Pick<ConnectionServices, 'openDatabase' | 'connections'>>(services)
  })
  const authority = createConnectionExternalInputAuthority({ executionHostId: 'local', runtimeId: () => runtime?.ownerIdentity().runtimeId,
    signal: shutdown.signal, clients: () => (options.clients?.() ?? []).flatMap(entry => 'runtimeOwnerIdentity' in entry.client ? [{ hostId: entry.hostId, client: entry.client }] : []), ingress: async () => {
    const ingress = (await services()).connections.ingress
    if (!ingress) throw new AgentMuxError('The original Host ingress owner is unavailable. Original inputs are retained.', 'EXTERNAL_INPUT_AUTHORITY_UNCONFIRMED')
    return ingress
  } })
  return {
    connections, authority, spatial,
    ...(moteConnections ? { moteConnections: moteConnections.moteConnections, motePreferences: moteConnections.motePreferences } : {}),
    ...(moteChat ? { moteChat: servicePort<MoteChatPort>(async () => (await services()).moteChat!) } : {}),
    async start(original: AgentMuxHeadlessRuntime) { runtime = original; await services() },
    async services() { return await services() },
    async close() { closed = true; shutdown.abort(); moteConnections?.close(); const owner = await opened; await owner?.close() }
  }
}

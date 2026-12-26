import { openSync, closeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { chmod, mkdir } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AgentMuxError } from '@agentmux/core'
import { ConnectionHost, type ConnectionAdapter } from './connection-host.js'
import { ConnectionApiHost } from './connection-api.js'
import { RoomBindingHost, type RoomBindingHostOptions } from './room-binding.js'
import { RoomProvisioningHost } from './room-provisioning.js'
import { deliveryPage, inspectDelivery, PublicationHost, type PublicationBindingsPort, type PublicationConversationPort } from './publication-host.js'
import { prepareNewConnectionStorage, publicationMaintenance } from './publication-maintenance.js'
import { PublicationStore } from './publication-store.js'
import { sharedReplyPort } from './shared-reply.js'
import { DurableIngressHost, type DurableIngressOptions } from './durable-ingress.js'
import { ConnectionReceivers, type ConversationActivity } from './connection-receivers.js'
import { MoteChatHost, composeMoteChatBindings, type MoteChatHostOptions } from './mote-chat.js'
import { createBuiltinConnectionAdapters } from './agent/index.js'
import type { ChannelMetadataChange, ConnectionPort } from '@agentmux/core/connections'
import type { MoteChatPort } from '@agentmux/core/mote-chat'
import { moteChatDiagnosisCode } from '@agentmux/core/mote-chat'
import { ConnectionSecrets } from './connection-secrets.js'
import { backupConnections, type ConnectionBackupReceipt } from './connection-backup.js'
import type { PublicationSpeakerReader } from './publication-speaker.js'

export type ConnectionServices = {
  connections: ConnectionPort
  onChannelMetadataChanged(listener: (change: ChannelMetadataChange) => void): () => void
  moteChat?: MoteChatPort
  assertOwnAgent?: MoteChatHost['assertOwnAgent']
  secrets: Pick<ConnectionSecrets, 'store' | 'inspect'>
  openDatabase(): Promise<DatabaseSync>
  backup(): Promise<ConnectionBackupReceipt>
  readonly database: DatabaseSync | null
  readonly bindings: RoomBindingHost | null
  readonly rooms: RoomProvisioningHost | null
  readonly publication: PublicationHost | null
  readonly ingress: DurableIngressHost | null
  close(): Promise<void>
}
type ConnectionDirectory = { lease?: number; database: DatabaseSync; connections: ConnectionHost; secrets: ConnectionSecrets }
type LiveServices = ConnectionDirectory & { publication?: PublicationHost; ingress?: DurableIngressHost; receivers?: ConnectionReceivers; moteChat?: MoteChatHost }
/** Optional failure stays local. A later exact operation retries storage on the same Host and database. */
export async function createConnectionServices(options: { directory: string | undefined; adapters?: readonly ConnectionAdapter[];
  activity?(hint: ConversationActivity): void
  connectionProxy?: import('./adapters/discord/egress.js').ResolveConnectionProxy;
  bindings?: Omit<RoomBindingHostOptions, 'connections'>; publication?: PublicationConversationPort; speaker?: PublicationSpeakerReader; ingress?: Pick<DurableIngressOptions, 'core' | 'authoritySource'>; moteChat?: Pick<MoteChatHostOptions, 'main' | 'replyAtOriginalOwner' | 'agents' | 'assertTarget' | 'assertReady' | 'member'> }): Promise<ConnectionServices> {
  const adapters = options.adapters ?? createBuiltinConnectionAdapters(options.connectionProxy)
  let live: LiveServices | undefined, opening: Promise<LiveServices> | undefined, closed = false
  let directoryOwner: ConnectionDirectory | undefined, openingDirectory: Promise<ConnectionDirectory> | undefined
  let maintenance: ReturnType<typeof publicationMaintenance> | undefined
  let backingUp: Promise<ConnectionBackupReceipt> | undefined, closing: Promise<void> | undefined
  const metadataListeners = new Set<(change: ChannelMetadataChange) => void>()
  const relayMetadata = (change: ChannelMetadataChange) => { for (const listener of metadataListeners) try { listener(change) } catch { /* Display notification does not own native intake. */ } }
  const directoryServices = async (): Promise<ConnectionDirectory> => {
    if (closed) throw new AgentMuxError('The original connection owner is closed.', 'CONNECTION_STORAGE_UNAVAILABLE')
    if (directoryOwner) return directoryOwner
    openingDirectory ??= (async () => {
      let database: DatabaseSync | undefined, lease: number | undefined
      try {
        const directory = options.directory
        if (typeof directory !== 'string' || !isAbsolute(directory)) throw new Error('The original absolute connection directory is unavailable.')
        await mkdir(directory, { recursive: true, mode: 0o700 })
        await chmod(directory, 0o700)
        if (options.ingress || options.publication) {
          const fd = openSync(join(directory, 'connections.owner.lock'), 'a+', 0o600)
          try {
            const native = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }
            if (!native.tryLock(fd)) throw new AgentMuxError('The original connection database has another live receive/publication owner. Its records and healthy Agents are retained.', 'CONNECTION_OWNER_BUSY')
            lease = fd
          } catch (error) { closeSync(fd); throw error }
        }
        const path = join(directory, 'connections.sqlite')
        database = new DatabaseSync(path); await chmod(path, 0o600)
        prepareNewConnectionStorage(database)
        const secrets = new ConnectionSecrets(database)
        const connections = new ConnectionHost({ database, secrets, adapters })
        connections.onChannelMetadataChanged(relayMetadata)
        if (closed) { connections.close(); throw new Error('Owner closed while opening.') }
        return directoryOwner = { ...(lease === undefined ? {} : { lease }), database, connections, secrets }
      } catch (error) {
        try { database?.close() } finally { if (lease !== undefined) closeSync(lease) }
        if (error instanceof AgentMuxError && error.code === 'CONNECTION_OWNER_BUSY') throw error
        throw new AgentMuxError('Connection storage is unavailable on this Host. Restore access to its original directory and retry.', 'CONNECTION_STORAGE_UNAVAILABLE')
      }
    })().finally(() => { openingDirectory = undefined })
    return await openingDirectory
  }
  // Binding and chat policy do not require an active receiver or outbox.
  function openPolicy(directory: ConnectionDirectory) {
    const { connections } = directory
    const bindings: RoomBindingHost | undefined = options.bindings ? new RoomBindingHost({ ...options.bindings, connections, ...(options.publication ? { lifecycle: {
      queueBindingNotice: (...args) => receiptsFor(directory).queueBindingNotice(...args),
      retireBindingPending: binding => receiptsFor(directory).retireBindingPending(binding)
    } } : {}) }) : undefined
    const moteChat = options.moteChat ? new MoteChatHost({ connections, sharedAudience: reference => { if (!bindings) throw new Error('Original publication owner unavailable'); return bindings.listCurrent(reference) }, ...(bindings ? { ordinaryAudience: reference => bindings.audience(reference) } : {}), ...(options.bindings?.executionRuntimeId ? { executionRuntimeId: options.bindings.executionRuntimeId } : {}), publication: () => live?.publication, ...(options.moteChat.replyAtOriginalOwner ? { replyAtOriginalOwner: options.moteChat.replyAtOriginalOwner } : {}), ...(options.moteChat.main ? { main: options.moteChat.main } : {}),
      session: async (hostId, sessionId, executionRuntimeId) => options.ingress?.core(hostId, executionRuntimeId)?.readAgentSession(sessionId, executionRuntimeId) ?? null, agents: options.moteChat.agents, assertTarget: options.moteChat.assertTarget,
      ...(options.moteChat.assertReady ? { assertReady: options.moteChat.assertReady } : {}), ...(options.moteChat.member ? { member: options.moteChat.member } : {}), ingress: () => ingressOwner }) : undefined
    const routing: PublicationBindingsPort | undefined = bindings && moteChat ? composeMoteChatBindings(bindings, moteChat) : bindings
    if (bindings) connections.bindings = moteChat ? {
      bind: (input, context) => bindings.bind(input, context),
      pause: (input, context) => bindings.pause(input, context),
      resume: (input, context) => bindings.resume(input, context),
      detach: (input, context) => bindings.detach(input, context),
      relink: (input, context) => bindings.relink(input, context),
      inherit: (input, context) => bindings.inherit(input, context),
      grant: (input, context) => bindings.grant(input, context),
      list: async input => routing!.discover!(input),
      inspect: async (input, projection) => {
        if ('bindingId' in input && input.bindingId) {
          const current = moteChat.readCurrent(input.bindingId)
          if (current) { const binding = input.revision === undefined ? current : moteChat.readExact(input.bindingId, input.revision)
            return { binding, current, operation: null, grants: binding ? moteChat.grants(binding.bindingId, binding.revision) : [], ...(current.inputOnly ? { inputOnly: true as const } : {}) } }
        }
        return await bindings.inspect(input, projection)
      }
    } : bindings
    const rooms = options.bindings ? new RoomProvisioningHost({ connections, spatial: options.bindings.spatial, ...(options.bindings.session ? { session: options.bindings.session } : {}) }) : undefined
    if (rooms) connections.rooms = { ...connections.rooms, create: (input, context) => rooms.create(input, context), inspect: input => rooms.inspect(input) }
    return { bindings, rooms, moteChat, routing, connections }
  }
  let policy: ReturnType<typeof openPolicy> | undefined
  function policyFor(directory: ConnectionDirectory) {
    try { return policy ??= openPolicy(directory) }
    catch { throw new AgentMuxError('The original connection policy is unavailable.', 'CONNECTION_STORAGE_UNAVAILABLE') }
  }
  const policyServices = async () => policyFor(await directoryServices())
  let api: ConnectionApiHost | undefined
  const apiServices = async () => {
    const directory = await directoryServices()
    // Inspect and replay of an original receipt never need the current binding tables.
    return api ??= new ConnectionApiHost(directory.connections, {
      get main() { return policyFor(directory).moteChat },
      sources: [
        input => policyFor(directory).bindings!.bindingIds(input),
        input => policyFor(directory).moteChat?.store.bindingIds(input.agentSessionId) ?? []
      ],
      current: id => {
        const { bindings, moteChat } = policyFor(directory)
        if (!moteChat?.readCurrent(id)) return bindings!.readCurrent(id)
        if (bindings?.readCurrent(id)) throw new AgentMuxError('Two original bindings share this identifier. Verify the original target.', 'ROOM_BINDING_MAPPING_CONFLICT')
        return moteChat.apiBinding(id)
      }
    })
  }
  // Retain the record owners independently of the live workers. Only ensure() starts traffic.
  let receipts: PublicationStore | undefined, ingressOwner: DurableIngressHost | undefined
  function receiptsFor(directory: ConnectionDirectory): PublicationStore {
    try {
      return receipts ??= new PublicationStore(directory.database,
        { readExact: (id, revision) => policyFor(directory).routing?.readExact(id, revision) ?? null },
        (bindingId, text) => policyFor(directory).moteChat?.quietGroupResponse(bindingId, text),
        connectionId => directory.connections.readConfiguration(connectionId)?.config.queryReactions,
        () => maintenance?.wake())
    } catch { throw new AgentMuxError('The original delivery records are unavailable.', 'CONNECTION_STORAGE_UNAVAILABLE') }
  }
  function ingressFor(directory: ConnectionDirectory) {
    if (closed) throw new AgentMuxError('The original connection owner is closed.', 'CONNECTION_STORAGE_UNAVAILABLE')
    if (ingressOwner) return ingressOwner
    const { bindings, routing, moteChat, connections } = policyFor(directory)
    if (!routing || !options.ingress) throw new AgentMuxError('The original ingress owner is unavailable.', 'CONTROL_UNAVAILABLE')
    ingressOwner = new DurableIngressHost({ connections, bindings: routing, authenticators: connections.ingressAuthenticators(), core: options.ingress.core, ...(options.ingress.authoritySource ? { authoritySource: options.ingress.authoritySource } : {}),
      ...(options.publication ? { contextPublications: { knownContextMessages: (...args) => receiptsFor(directory).knownContextMessages(...args) }, queryReceived: (binding, record) => live?.publication?.receiveQuery(binding, record) } : {}),
      ...(moteChat ? { moteGroupAtIntake: input => moteChat.groupAtIntake(input), ...(bindings ? { groupBindingAtIntake: input => bindings.findActiveAudience(input) } : {}),
      inputRoute: record => moteChat.inputRoute(record.ingressId), inputTarget: (record, binding) => (record.conversationKind === 'direct' || record.group?.mote) && moteChat.hasAdmission(record.ingressId, binding.bindingId, record.actor)
        ? { kind: 'session-conversation' as const } : undefined,
      prepareInput: async (record, selection) => {
        if (record.group?.mote && !record.group.target) {
          try {
            const guidance = record.group.mote.mode ? await moteChat.groupInputGuidance(record, selection === 'mention') : undefined
            const groupBinding = await moteChat.prepareGroup(record)
            live?.publication?.refresh()
            return { state: 'ready' as const, groupBinding, ...(guidance ? { guidance } : {}) }
          } catch (error) {
            if (error instanceof AgentMuxError && ['INGRESS_ACTOR_NOT_AUTHORIZED', 'MOTE_CHAT_ROUTE_CHANGED', 'INGRESS_INPUT_OUTSIDE_SCOPE', 'MOTE_CHAT_GROUP_PARTICIPANTS_UNCONFIRMED'].includes(error.code)) return { state: 'refused' as const, code: error.code }
            throw error
          }
        }
        if (record.conversationKind === 'direct') {
          try {
            const binding = await moteChat.prepareIncoming({ ...record, conversationKind: 'direct' })
            if (binding && !binding.inputOnly) {
              live?.publication?.refresh()
              live?.publication?.receiveQuery(binding, record, () => moteChat.hasAdmission(record.ingressId, binding.bindingId, record.actor))
            }
          }
          catch (error) {
            if (error instanceof AgentMuxError && error.code === 'MOTE_CHAT_QUOTA_EXHAUSTED') return { state: 'refused' as const, code: error.code }
            throw new AgentMuxError('The original private-chat preparation is unavailable. Its intake and creation are retained.',
              moteChatDiagnosisCode(error instanceof AgentMuxError ? error.code : undefined) ?? 'INGRESS_PREPARATION_UNAVAILABLE')
          }
        }
        return { state: 'ready' as const }
      } } : {}) })
    return ingressOwner
  }
  const readIngress = async () => ingressFor(await directoryServices())
  const ensure = async (): Promise<LiveServices> => {
    const directory = await directoryServices()
    if (live) return live
    opening ??= (async () => {
      const { connections } = directory
      let publication: PublicationHost | undefined, ingress: DurableIngressHost | undefined, receivers: ConnectionReceivers | undefined
      try {
        const { moteChat, routing } = policyFor(directory)
        if (closed) throw new Error('Owner closed while opening.')
        const publicationStore = options.publication ? receiptsFor(directory) : undefined
        ingress = routing && options.ingress ? ingressFor(directory) : undefined
        publication = routing && options.publication ? new PublicationHost({ connections, ...(publicationStore ? { store: publicationStore } : {}), bindings: routing, conversation: options.publication, ...(ingress ? { permissions: ingress.permissions, queryFeedback: true, queryInput: {
          observe: (binding, wake) => ingress!.observeQueryInputs(binding, wake),
          changes: (binding, input) => ingress!.readQueryInputChanges(binding, input),
          inspect: input => ingress!.inspect(input),
          authorized: (query, binding) => ingress!.queryAuthorized(query) && (query.conversationKind !== 'direct' || moteChat?.hasAdmission(query.ingressId, query.input?.author.bindingId ?? binding.bindingId, query.actor) === true)
        } } : {}),
          ...(options.speaker ? { speaker: async (reference, signal, mote) => {
            const generation = mote ? undefined : moteChat?.store.generationBySession(reference.agentSessionId)?.generation
            const target = mote ?? (generation?.executionHostId === reference.hostId ? generation.target : undefined)
            return options.speaker!(reference, signal, target)
          } } : {}) }) : undefined
        if (publication) connections.delivery = publication
        if (ingress) connections.ingress = ingress
        if (publication && routing && ingress) connections.sharedReply = sharedReplyPort(connections, routing, ingress, publication.store)
        receivers = ingress ? new ConnectionReceivers(connections, ingress, options.activity) : undefined
        if (publication && directory.lease !== undefined) {
          maintenance = publicationMaintenance(directory.database, () => closed || !!backingUp)
          maintenance.wake()
        }
        return live = { ...directory, ...(publication ? { publication } : {}), ...(ingress ? { ingress } : {}), ...(receivers ? { receivers } : {}), ...(moteChat ? { moteChat } : {}) }
      } catch (error) {
        receivers?.close(); publication?.close()
        throw new AgentMuxError('Connection storage is unavailable on this Host. Existing Agents remain available. Restore access to the Host connection storage and retry the original operation.', 'CONNECTION_STORAGE_UNAVAILABLE')
      }
    })().finally(() => { opening = undefined })
    return await opening
  }
  // The transaction (including pending retirement) has returned its durable result.
  // Receiver configuration is independent of member and binding edits.
  function changed(result: import('@agentmux/core/connections').RoomBindingOperation) {
    if (result.state === 'applied') {
      if (result.action === 'grant' || result.action === 'inherit') live?.publication?.refreshMember(result.binding.bindingId)
      else live?.publication?.refresh()
    }
    return result
  }
  // An old owner can relinquish this exact database after startup. Recover without a GUI read;
  // only an unopened owner is retried, never a healthy receiver or an unknown native effect.
  const recovery = options.ingress || options.publication ? setInterval(() => {
    if (!closed && !live) void ensure().catch(() => {})
  }, 5_000) : undefined
  recovery?.unref()
  // Warm the optional owner without making its availability a Host startup prerequisite.
  await ensure().catch(() => {})
  return {
    onChannelMetadataChanged: listener => { metadataListeners.add(listener); return () => { metadataListeners.delete(listener) } },
    get bindings() { return policy?.bindings ?? null },
    get rooms() { return policy?.rooms ?? null },
    get publication() { return live?.publication ?? null },
    get ingress() { return live?.ingress ?? null },
    get database() { return directoryOwner?.database ?? null },
    openDatabase: async () => (await directoryServices()).database,
    backup: () => {
      if (closed) return Promise.reject(new AgentMuxError('The original connection owner is closed. Its retained database must be backed up through its current owner.', 'CONNECTION_STORAGE_UNAVAILABLE'))
      return backingUp ??= (async () => {
        const owner = await directoryServices()
        return await backupConnections(owner.database, dirname(owner.database.location()!))
      })().finally(() => { backingUp = undefined })
    },
    ...(options.moteChat ? {
      assertOwnAgent: async (target, context) => (await policyServices()).moteChat!.assertOwnAgent(target, context),
      moteChat: {
      groupPolicy: async (input, context) => (await policyServices()).moteChat!.groupPolicy(input, context),
      reply: async (input, context) => (await ensure()).moteChat!.reply(input, context),
      replies: async (input, context) => {
        if (options.ingress) await readIngress()
        return (await policyServices()).moteChat!.replies(input, context)
      },
      configure: async (input, context) => (await policyServices()).moteChat!.configure(input, context),
      inspect: async (input, context) => (await policyServices()).moteChat!.inspect(input, context),
      diagnose: async (input, context) => {
        const owner = live?.moteChat
        if (!owner) throw new AgentMuxError('The original Mote chat owner is unavailable. Diagnosis does not restart it.', 'CONTROL_UNAVAILABLE')
        return await owner.diagnose(input, context)
      },
      history: async (input, context) => (await policyServices()).moteChat!.history(input, context),
      audience: async (input, context) => (await policyServices()).moteChat!.audience(input, context),
      allocate: async (input, context) => (await policyServices()).moteChat!.allocate(input, context),
      events: async (input, context) => {
        if (options.ingress) await readIngress()
        return (await policyServices()).moteChat!.events(input, context)
      },
      review: async (input, context) => (await ensure()).moteChat!.review(input, context)
    } satisfies MoteChatPort } : {}),
    connections: {
      ...(options.publication && options.bindings && options.ingress ? { sharedReply: { call: async (method, input, context) => (await ensure()).connections.sharedReply!.call(method, input, context) } } : {}),
      linkPreview: async (input, context) => (await ensure()).connections.linkPreview(input, context),
      ...(options.bindings ? { api: {
        meeting: async (input, context) => (await apiServices()).meeting(input, context),
        identities: async (input, context) => (await apiServices()).identities(input, context),
        request: async (input, context) => (await apiServices()).request(input, context),
        inspect: async (input, context) => (await apiServices()).inspect(input, context),
        image: async (input, context) => (await apiServices()).image(input, context)
      } satisfies import('@agentmux/core/connections').ConnectionApiPort } : {}),
      applicationAccess: {
        get: async input => (await directoryServices()).connections.applicationAccess.get(input),
        configure: async (input, context) => { const owner = await directoryServices(), result = await owner.connections.applicationAccess.configure(input, context); if (result.state === 'applied') live?.publication?.refreshAccess(result.grant.adapterId, result.grant.actor.application); return result },
        inspect: async input => (await directoryServices()).connections.applicationAccess.inspect(input)
      },
      ownsEnrollmentConnection: async (connectionId, agentSessionId, hostId) => (await directoryServices()).connections.ownsEnrollmentConnection(connectionId, agentSessionId, hostId),
      service: {
        get: async input => (await directoryServices()).connections.service.get(input),
        configure: async input => { const owner = await directoryServices(); const result = await owner.connections.service.configure(input); live?.receivers?.refresh(); live?.publication?.refresh(); return result },
        inspect: async input => (await directoryServices()).connections.service.inspect(input)
      },
      metadata: {
        watch: async (changed, ended, context) => (await directoryServices()).connections.metadata.watch(changed, ended, context),
        get: async (input, context) => (await directoryServices()).connections.metadata.get(input, context),
        list: async (input, context) => (await directoryServices()).connections.metadata.list(input, context),
        refresh: async (input, context) => (await ensure()).connections.metadata.refresh(input, context),
        clear: async (input, context) => (await ensure()).connections.metadata.clear(input, context)
      },
      profile: {
        get: async (input, context) => (await directoryServices()).connections.profile!.get(input, context),
        inspect: async (input, context) => (await directoryServices()).connections.profile!.inspect(input, context),
        list: async (input, context) => (await directoryServices()).connections.profile!.list(input, context)
      },
      setup: {
        begin: async (input, context) => (await ensure()).connections.setup!.begin(input, context),
        advance: async (input, context) => (await ensure()).connections.setup!.advance(input, context),
        inspect: async (input, context) => (await directoryServices()).connections.setup!.inspect(input, context),
        list: async (input, context) => (await directoryServices()).connections.setup!.list(input, context)
      },
      enrollment: {
        begin: async (input, context) => (await ensure()).connections.enrollment!.begin(input, context),
        advance: async (input, context) => { const owner = await ensure(); const result = await owner.connections.enrollment!.advance(input, context); if (result.operation?.configuration === 'configured') { owner.receivers?.refresh(); owner.publication?.refresh() }; return result },
        inspect: async (input, context) => (await directoryServices()).connections.enrollment!.inspect(input, context),
        list: async (input, context) => (await directoryServices()).connections.enrollment!.list(input, context)
      },
      rooms: {
        list: async input => (await directoryServices()).connections.rooms!.list!(input),
        search: async input => (await directoryServices()).connections.rooms!.search!(input),
        get: async input => (await directoryServices()).connections.rooms!.get!(input),
        members: async input => (await directoryServices()).connections.rooms!.members!(input),
        createLink: async (input, context) => (await ensure()).connections.rooms!.createLink!(input, context),
        inspectLink: async input => (await directoryServices()).connections.rooms!.inspectLink!(input),
        ...(options.bindings ? {
          create: async (input, context) => (await policyServices()).rooms!.create(input, context),
          inspect: async input => (await policyServices()).rooms!.inspect(input)
        } satisfies import('@agentmux/core/connections').RoomProvisioningPort : {})
      } satisfies import('@agentmux/core/connections').RoomPort,
      ...(options.bindings ? { bindings: {
        inspect: async (input, projection) => (await policyServices()).connections.bindings!.inspect(input, projection),
        list: async input => (await policyServices()).connections.bindings!.list(input),
        bind: async (input, context) => changed(await (await policyServices()).bindings!.bind(input, context)),
        pause: async (input, context) => changed(await (await policyServices()).bindings!.pause(input, context)),
        resume: async (input, context) => changed(await (await policyServices()).bindings!.resume(input, context)),
        detach: async (input, context) => changed(await (await policyServices()).bindings!.detach(input, context)),
        relink: async (input, context) => changed(await (await policyServices()).bindings!.relink(input, context)),
        inherit: async (input, context) => changed(await (await policyServices()).bindings!.inherit(input, context)),
        grant: async (input, context) => changed(await (await policyServices()).bindings!.grant(input, context))
      } satisfies import('@agentmux/core/connections').RoomBindingsPort } : {}),
      ...(options.publication && options.bindings ? { delivery: {
        inspect: async input => {
          const directory = await directoryServices()
          return live?.publication ? live.publication.inspect(input) : inspectDelivery(receiptsFor(directory), input)
        },
        list: async input => {
          const directory = await directoryServices()
          if (live?.publication) return live.publication.list(input)
          const { page } = deliveryPage(receiptsFor(directory), policyFor(directory).routing!, input)
          return { ...page, observation: { state: 'unknown' as const, reason: 'not-started' as const },
            ...(input.includeSourceReadEvidence ? { sourceReadEvidence: { observation: null, checkpoint: null } } : {}) }
        },
        retry: async (input, context) => (await ensure()).publication!.retry(input, context),
        recoverSource: async (input, context) => (await ensure()).publication!.recoverSource(input, context)
      } satisfies import('@agentmux/core/connections').ConnectionDeliveryPort } : {}),
      ...(options.ingress && options.bindings ? { ingress: {
        listAudience: async input => (await readIngress()).listAudience(input),
        inspect: async (input, context) => (await readIngress()).inspect(input, context),
        list: async input => (await readIngress()).list(input),
        authority: async input => (await ensure()).ingress!.authority(input),
        recordAuthority: async input => (await ensure()).ingress!.recordAuthority(input),
        rejoin: async (input, context) => (await ensure()).ingress!.rejoin(input, context)
      } satisfies import('@agentmux/core/connections').ConnectionIngressPort } : {}),
      delete: async (input, context) => { const owner = await ensure(); const result = await owner.connections.delete(input, context); owner.receivers?.refresh(); owner.publication?.refresh(); return result },
      inspectDeletion: async input => (await directoryServices()).connections.inspectDeletion(input),
      list: async () => (await directoryServices()).connections.list(),
      tokenEnrollment: {
        adapters: async () => adapters.filter(adapter => adapter.identifyCredential && !adapter.hostIdentity).map(adapter => adapter.adapterId),
        hostIdentities: async () => adapters.flatMap(adapter => adapter.hostIdentity ? [{ adapterId: adapter.adapterId, format: adapter.hostIdentity.format }] : []),
        enroll: async (input, context) => {
          const owner = await ensure()
          const result = await owner.connections.enrollToken(input, context)
          owner.publication?.refresh(); owner.receivers?.refresh()
          return result
        }
      },
      identifyCredential: async (input, signal) => (await ensure()).connections.identifyCredential(input, signal),
      inspect: async input => (await directoryServices()).connections.inspect(input),
      receiver: { recover: async (input, context) => (await ensure()).connections.receiver.recover(input, context),
        inspect: async (input, context) => (await ensure()).connections.receiver.inspect(input, context) },
      configure: async input => { const owner = await directoryServices(); const result = await owner.connections.configure(input); live?.publication?.refresh(); live?.receivers?.refresh(); return result },
      test: async input => (await ensure()).connections.test(input)
    },
    secrets: { store: async (input, assertCurrent) => (await directoryServices()).secrets.store(input, assertCurrent), inspect: async operationId => (await directoryServices()).secrets.inspect(operationId) },
    close: () => closing ??= (async () => {
      maintenance?.close(); maintenance = undefined
      closed = true; if (recovery) clearInterval(recovery); metadataListeners.clear()
      const failures: unknown[] = []
      for (const cancel of [() => live?.receivers?.close(), () => ingressOwner?.close(), () => live?.publication?.close()]) {
        try { cancel() } catch (error) { failures.push(error) }
      }
      if (backingUp) await backingUp.catch(() => {})
      if (opening) await opening.catch(() => {})
      if (openingDirectory) await openingDirectory.catch(() => {})
      const owner = directoryOwner
      ingressOwner = undefined
      receipts = undefined
      api = undefined
      policy = undefined
      live = undefined
      directoryOwner = undefined
      for (const release of [() => owner?.connections.close(), () => owner?.database.close(),
        () => { if (owner?.lease !== undefined) closeSync(owner.lease) }]) {
        try { release() } catch (error) { failures.push(error) }
      }
      if (failures.length) throw failures[0]
    })()
  }
}

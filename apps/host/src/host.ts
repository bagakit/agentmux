import { createHostContext } from './context/index.js'
import { createHostContextStorageRecoverySource, hostContextStorageDirectory } from './context/storage-recovery.js'
import { homeZoneId } from './mote-model.js'
import { createAutomationPort } from './automation-workspace.js'
import { createAutomationAgentOwner, createHostAutomation } from './automation-owner.js'
import { createMoteScheduleThreads, type InternalScheduleThread } from './mote-schedule-threads.js'
import { moteExecutorPriority } from '@agentmux/core/mote-preferences'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { readMoteQuickModeSource, moteQuickModeDefaults } from './mote-quick-mode-source.js'
import { createMoteGroupMemberOrigin } from './mote-group-member-origin.js'
import { createHostMoteChat } from './mote-chat.js'
import { createHostMoteGroups, ownsMoteWork } from './mote-group.js'
import { MoteGroupStore } from './mote-group-store.js'
import { createHostWorkspaceResources } from './workspace-resources.js'
import { createDesktopStorageRecoverySource } from './desktop-storage-recovery.js'
import { createHostFolderDirectoryOwner } from './folder-directory-owner.js'
import { createHostFolderSpaceResource } from './folder-space-resource.js'
import { createHostMoteMainReader, createHostMoteDialogue } from './mote-dialogue.js'
import { createHostMoteDirect } from './mote-direct.js'
import { MoteDialogueStore } from '@agentmux/core/mote-dialogue-store'
import { HostMoteQuickPreferences } from './mote-quick-preferences.js'
import { createHostMotePresence } from './mote-presence.js'
import { createHostContent } from './content-owner.js'
import { createHostMoteInputSource } from './mote-input-source.js'
import { createHostSettingsResourceRead } from './settings-resource-read.js'
import { readHostSettingsHosts } from './settings-hosts-read.js'
import { createHostAppearanceObservation } from './host-appearance.js'
import { createHostMobileIncidents } from './mobile-incidents.js'
import { createHostSpatialAgentControl } from './spatial-agent-control.js'
import { createHostGoals } from './goals.js'
import { projectWorkspaces } from './workspace-projects.js'
import { readPresentationConfiguration } from './presentation-configuration.js'
import { moteOwnedWorkspaceRoots, readConfiguredExecutor, readConfiguredExecutors, readConfiguredExecutorChoices } from './mote-resources.js'
import { SCRATCH_WORKSPACE_ID } from './mote-topic-model.js'
import { createHostSnapshotObservation } from './snapshot-observation.js'
import { createHostSpatialPresentation } from './spatial-presentation.js'
import { createDesktopInputContextCaptureReader } from './input-context-capture-reader.js'
import { dirname, join } from 'node:path'
import { AgentMuxFileAgentSessionStore, AgentMuxSpatialStateStore, AgentMuxError,
  startHeadlessAgentMux, connectAgentMuxRpc, spatialCatalog, rpcControlResult, defaultAgentMuxControlSocketPath, isMoteChatMethod,
  type AgentMuxAgentSessionStore, type AgentMuxClientOptions, type AgentMuxRpcCallContext, type AgentMuxRpcMethod,
  type AgentMuxRpcParams, type AgentMuxRpcResult, type AgentMuxRpcStreamMethod,
  type AgentMuxRpcStreamParams, type AgentMuxRpcSubscriptionOptions,
  type AgentProvider, type AgentMuxRpcMobileAccessState, type AgentMuxRpcMobileLinkCandidate } from '@agentmux/core'
import { isConnectionMethod } from '@agentmux/core/connections'
import { observeRead } from '@agentmux/core/observation-read'
import { isMoteConnectionMethod } from '@agentmux/core/mote-connections'
import { createAgentMuxDeviceAccess, createDeviceAdministration } from '@agentmux/core/device-access'
import { networkInterfaces } from 'node:os'
import { startLocalRelay } from '@agentmux/relay/local'
import { startRelayTransport, type RelayTransportController, type RelayLogger } from '@agentmux/relay/server'
import { connectionLinkUrl, CONNECTION_METADATA_PATH, CONNECTION_ROUTE_HEADER, MAX_ALTERNATE_RELAYS, type ConnectionOffer } from '@agentmux/relay/offer'
import { createInterfacePortLabels, defaultRouteInterface, mobileLinkCandidates } from './mobile-link-candidates.js'
import { exportPublicKey } from '@agentmux/relay/e2ee'
import { attachAgentMuxRpcRelaySocket } from '@agentmux/core/relay-publisher'
import { createOutboundRelayAccess } from './outbound-relay.js'
import { MobileAssetsOwner } from './mobile-assets-owner.js'
import { MobileSnapshots } from './mobile-snapshots.js'
import { createCapsuleDesktopAdapters } from './capsules.js'
import { createHostConnectionOwner, type HostConnectionOptions } from './connections.js'
import { createHostAgentLearning } from './agent-learning.js'
import { FileUploadOwner } from './file-upload-owner.js'
import { createHostMoteAvatarRead } from './mote-avatar-read.js'
import { configuredTailcatListener } from './tailcat-listener.js'
import { prepareTailcatKey } from './tailcat-key.js'
import { configuredRouteEdge, configuredRouteEdges } from './host-route-edges.js'
export type AgentMuxHostOptions = {
  prepareExecutionEnvironment?: AgentMuxClientOptions['prepareExecutionEnvironment']
  store: AgentMuxAgentSessionStore
  providers?: readonly AgentProvider[]
  socketPath?: string
  desktopSocketPath?: string
  connections?: Omit<HostConnectionOptions, 'clients'>
  executionHosts?: {
    clients: NonNullable<HostConnectionOptions['clients']>
    ready?(): Promise<void>
    configurationIssue?(): string | undefined
    subscribeClients?(listener: () => void): () => void
  }
  /** Reference to the original client configuration, never a Host configuration copy. */
  configurationPath?: string
  /** The saved Host record behind each served route, read by Host observations. */
  hostConfiguration?: (hostId: string) => import('./host-configuration.js').HostConfig | null
  mobileBuildDirectory?: string
  /** false selects local-only startup. Zero still requests an ephemeral listener. */
  mobilePort?: number | false
  /** Explicit private configuration, read once by this original Host after Core is serving. */
  outboundRelayConfigurationPath?: string
  relayGateway?: import('@agentmux/core/relay-gateway').AgentMuxRelayGatewaySource
  fileUploads?: import('@agentmux/core/files').AgentMuxRpcFileUploadsOwner
  inputContextCaptureReader?: import('@agentmux/core').AgentInputContextCaptureReader
  externalInputAuthority?: import('@agentmux/core').AgentExternalInputAuthorityPort
  shutdown?: () => void | Promise<void>
}

/** The Node Host owns the original Core. Desktop and phones only own client connections. */
export async function startAgentMuxHost(options: AgentMuxHostOptions) {
  const path = options.socketPath ?? defaultAgentMuxControlSocketPath()
  const desktopPath = options.desktopSocketPath ?? `${path}.desktop`
  let moteMain: ReturnType<typeof createHostMoteMainReader> | undefined
  const executionHosts = options.executionHosts
  const connectionOwner = options.connections ? createHostConnectionOwner({ ...options.connections,
    activity: hint => userContext?.owner.conversationActivity(hint),
    ...(executionHosts ? { clients: executionHosts.clients } : {}), moteMain: () => moteMain }) : undefined
  const fileUploads = options.fileUploads ?? new FileUploadOwner()
  let runtime: Awaited<ReturnType<typeof startHeadlessAgentMux>> | undefined
  const deviceAccess = createAgentMuxDeviceAccess(options.store)
  let initializingMobile: Promise<void> | undefined, disposal: Promise<void> | undefined
  let closing = false
  const resourceShutdown = new AbortController()
  function observeOptional<T>(work: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const abort = () => reject(new AgentMuxError('The original Host optional observation stopped.', 'CONTROL_CANCELLED'))
      resourceShutdown.signal.addEventListener('abort', abort, { once: true })
      work.then(resolve, reject).finally(() => resourceShutdown.signal.removeEventListener('abort', abort))
      if (resourceShutdown.signal.aborted) abort()
    })
  }
  let relay: RelayTransportController | undefined
  let outbound: ReturnType<typeof createOutboundRelayAccess> | undefined
  let local: Awaited<ReturnType<typeof startLocalRelay>> | undefined
  let automation: ReturnType<typeof createHostAutomation> | undefined
  let goals: ReturnType<typeof createHostGoals> | undefined
  let userContext: ReturnType<typeof createHostContext> | undefined
  let motePresence: ReturnType<typeof createHostMotePresence> | undefined
  let mobileIncidents: ReturnType<typeof createHostMobileIncidents> | undefined
  let tailcat: ReturnType<typeof configuredTailcatListener> | undefined
  const closeResources = async () => {
    closing = true; mobileSnapshots.dispose(); resourceShutdown.abort(); deviceAccess.close()
    mobileState = { state: 'unavailable', message: '原 Host 可选连接已停止；Agent 会话保留。' }
    const errors: unknown[] = []
    for (const close of [() => outbound?.close(), () => tailcat?.close(), () => relay?.stop(), () => local?.stop(), () => deviceAccess.flush(),
      () => content?.topicStorage.close(), () => mobileIncidents?.flush(), () => moteDirect?.dispose(), () => moteGroups?.dispose(), () => motePresence?.dispose(), () => userContext?.close(), () => goals?.dispose(), () => automation?.progress.stop(), () => connectionOwner?.close(), () => runtime?.stop()]) {
      try { await close() } catch (error) { errors.push(error) }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length) throw new AggregateError(errors, 'Host shutdown has unconfirmed resource releases. Original Agent Runs are retained.')
  }
  const mobileAssets = new MobileAssetsOwner('local')
  const mobileSnapshots = new MobileSnapshots('local')
  let mobileState: AgentMuxRpcMobileAccessState = { state: 'starting', message: '正在启动手机连接' }
  // The link for one chosen local address; candidates are read when a link is requested.
  const interfacePortLabels = createInterfacePortLabels()
  let offerUrl: ((address?: string) => Promise<{ url: string; offer: ConnectionOffer; candidates: AgentMuxRpcMobileLinkCandidate[] }>) | undefined
  const getAuthority = deviceAccess.authority
  const getDaemonKey = deviceAccess.keyPair
  outbound = createOutboundRelayAccess({ ...(options.outboundRelayConfigurationPath ? { configurationPath: options.outboundRelayConfigurationPath } : {}),
    authority: getAuthority, keyPair: async () => {
      if (!(options.store instanceof AgentMuxFileAgentSessionStore)) throw new AgentMuxError('Outbound access requires the original durable Host identity.', 'CONTROL_UNAVAILABLE')
      return await getDaemonKey()
    } })
  const desktopClient = async (context: AgentMuxRpcCallContext) => {
    if (context.principal?.kind === 'device' && !context.forwarding) throw new AgentMuxError(
      'The original device forwarding authority is unavailable. Keep this operation and reconnect to its original Host.', 'CONTROL_UNAVAILABLE')
    return await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: desktopPath },
      ...(context.caller ? { credentials: context.caller } : {}),
      ...(context.runtimeFence ? { runtimeFence: context.runtimeFence } : {}),
      ...(context.principal?.kind === 'device' ? { forwarding: context.forwarding! } : {}) })
  }
  const configurationPath = options.configurationPath ?? options.connections?.moteConfigurationPath
  tailcat = configuredTailcatListener(configurationPath, { socketPath: path,
    ...(options.prepareExecutionEnvironment ? { prepareEnvironment: options.prepareExecutionEnvironment } : {}) })
  if (options.store instanceof AgentMuxFileAgentSessionStore) mobileIncidents = createHostMobileIncidents({
    directory: join(dirname(options.store.path), 'mobile-web-incidents'), desktop: desktopClient,
    ...(configurationPath ? { originalMainDirectory: join(dirname(configurationPath), 'client-incidents') } : {}) })
  const avatarConfigurationPath = options.connections?.moteConfigurationPath ?? configurationPath
  const moteAvatars = avatarConfigurationPath ? createHostMoteAvatarRead({ configurationPath: avatarConfigurationPath }) : undefined
  const agentLearning = configurationPath && options.store instanceof AgentMuxFileAgentSessionStore ? createHostAgentLearning({
    configurationPath, directory: join(dirname(options.store.path), 'agent-learning'),
    ...(connectionOwner ? { spatial: connectionOwner.spatial } : {}),
    runtime: () => { if (!runtime) throw new AgentMuxError('The original Host is not yet available. Learning operations and existing Agents are retained.', 'CONTROL_UNAVAILABLE'); return runtime },
    desktop: desktopClient
  }) : undefined
  // Whether a phone can be given an address at all is read synchronously from the OS adapters, so a Mac
  // with no local-network address reports unavailable here instead of only when a link is requested.
  const mobileAccessState = (url?: string): AgentMuxRpcMobileAccessState => {
    if (local && !mobileLinkCandidates(networkInterfaces(), null).length) {
      return { ...mobileState, state: 'unavailable', message: '这台 Mac 当前没有局域网地址，手机暂时连不上；Agent 会话不受影响。' }
    }
    try { return { ...mobileState, ...(url ? { origin: new URL(url).origin } : {}) } }
    catch { return { ...mobileState, state: 'unavailable', message: '当前没有可用的局域网地址；连接记录和 Agent 会话保留。' } }
  }
  const spatialState = connectionOwner?.spatial ?? new AgentMuxSpatialStateStore()
  const workspaceResources = configurationPath ? createHostWorkspaceResources(configurationPath,spatialState,()=>originalRuntime().ownerIdentity().runtimeId) : undefined
  const content = configurationPath ? createHostContent({ configurationPath, spatial: spatialState,
    ...(workspaceResources ? { resources: workspaceResources } : {}),
    directoryScope: isRelated => {
      if (!runtime) throw new AgentMuxError('The original Core directory admission is not yet available. Original files and Agents are retained.', 'CONTROL_UNAVAILABLE')
      return runtime.client.retainExecutionDirectoryMutation(isRelated)
    }
  }) : undefined
  const originalRuntime = () => {
    if (!runtime) throw new AgentMuxError('The original Host is not yet available. Original operations and healthy Agents are retained.', 'CONTROL_UNAVAILABLE')
    return runtime
  }
  if (configurationPath) {
    automation = createHostAutomation({ configurationPath, runtime: originalRuntime,
      ...(executionHosts ? { clients: executionHosts.clients } : {}),
      ...(executionHosts?.subscribeClients ? { subscribeClients: executionHosts.subscribeClients } : {}) })
    goals = createHostGoals({ configurationPath, spatial: spatialState, runtime: originalRuntime,
    desktopCloseoutOccupation: async (agentSessionId, closeoutRunId, context, closeout) => {
      const desktop = await desktopClient(closeout ? { transport: 'unix' } : context)
      try {
        const result = await desktop.call('message.pending.ls', { agentSessionId, closeoutRunId, ...(closeout ? { closeout } : {}) }, context.signal ? { signal: context.signal } : {})
        return result.agentSessionId === agentSessionId && result.occupation?.runId === closeoutRunId &&
          result.occupation.operationId === closeout?.operationId ? result.occupation.state : 'unknown'
      } finally { await desktop.dispose() }
    },
    ...(executionHosts ? { clients: executionHosts.clients } : {}),
    ...(executionHosts?.subscribeClients ? { subscribeClients: executionHosts.subscribeClients } : {}),
    ...(content?.files ? { files: input => content.files!.read(input) } : {}),
    projects: async () => projectWorkspaces((await readPresentationConfiguration(configurationPath)).workspaces.filter(workspace => workspace.id !== SCRATCH_WORKSPACE_ID))
      .map(project => ({ projectId: project.id, name: project.name })),
    coreCall: async (hostId, method, params, context) => {
      if (hostId === 'local') return await originalRuntime().server.callRpc(method, params, context)
      const matches = executionHosts?.clients().filter(value => value.hostId === hostId) ?? []
      const client = matches.length === 1 ? matches[0]!.client : undefined
      if (!client || !('forwardRpc' in client) || !client.forwardRpc) throw new AgentMuxError('The exact original Goal message Host is unavailable or ambiguous. Original messages and Agents are retained.', 'CONTROL_UNAVAILABLE')
      return await client.forwardRpc(method, params, context)
    } }, automation)
  }
  moteMain = configurationPath && content?.files ? createHostMoteMainReader({ configurationPath, spatial: spatialState, files: content.files }) : undefined
  if (moteMain && configurationPath && options.store instanceof AgentMuxFileAgentSessionStore) {
    userContext = createHostContext({ path: join(dirname(options.store.path),'user-context.sqlite'),
      configurationPath, main: moteMain,
      ...(automation ? { automation: automation.progress.automation } : {}),
      agentAudience: async () => connectionOwner?.services()
    })
  }
  const moteDialogue = moteMain && options.store instanceof AgentMuxFileAgentSessionStore ? createHostMoteDialogue({
    main: moteMain, spatial: spatialState, store: new MoteDialogueStore(join(dirname(options.store.path), 'mote-dialogue.sqlite')),
    qualifyHeartbeatSource: (source, main, context) => {
      if (!motePresence) throw new AgentMuxError('The original heartbeat source owner is unavailable. Retain its source and report.', 'CONTROL_UNAVAILABLE')
      return motePresence.qualifyHeartbeatSource(source, main, context)
    },
    clientForHost: hostId => {
      if (hostId === 'local') return originalRuntime().client
      const matches = executionHosts?.clients().filter(value => value.hostId === hostId) ?? []
      if (matches.length !== 1) throw new AgentMuxError('The exact original message Host is unavailable or ambiguous. Its source is retained.', 'CONTROL_UNAVAILABLE')
      return matches[0]!.client
    }
  }) : undefined
  if (configurationPath && content?.files && moteMain && automation) motePresence = createHostMotePresence({ ...(userContext ? { contextHeartbeat: userContext.heartbeat } : {}), configurationPath, spatial: spatialState, files: content.files, main: moteMain, roles: moteMain.roles, schedules: automation.progress, ...(executionHosts?.subscribeClients ? { subscribeClients: executionHosts.subscribeClients } : {}),
    clients: () => [...(runtime ? [{ hostId: 'local', client: runtime.client }] : []), ...(executionHosts?.clients() ?? [])] })
  const moteQuickPreferences = content?.files && moteMain ? new HostMoteQuickPreferences({ files: content.files, main: moteMain,
    ...(moteDialogue ? { recordMainSource: moteDialogue.recordMainSource, prepareMainSource:moteDialogue.prepareMainSource } : {}),
    catalog: async () => { const state = await spatialState.read(); return state ? spatialCatalog(state.graph) : null },
    executors: () => readConfiguredExecutorChoices(configurationPath!),
    ...(motePresence ? { maintenance: motePresence.read, changed: motePresence.invalidate, adoptGuidance: motePresence.adoptGuidance } : {}) }) : undefined
  const conversationAgents = configurationPath && options.store instanceof AgentMuxFileAgentSessionStore
    ? createHostMoteChat({ configurationPath, spatial: spatialState, runtime: originalRuntime }).agents : undefined
  const moteGroupStore = options.store instanceof AgentMuxFileAgentSessionStore
    ? new MoteGroupStore(join(dirname(options.store.path), 'mote-groups.sqlite')) : undefined
  const moteGroupMemberOrigin = configurationPath && conversationAgents && moteGroupStore
    ? createMoteGroupMemberOrigin({ configurationPath, launchDirectory: join(dirname(moteGroupStore.path), 'mote-group-member-launches'),
      agents: conversationAgents, runtime: originalRuntime }) : undefined
  const moteGroups = conversationAgents && moteGroupStore ? createHostMoteGroups({
    store: moteGroupStore,
    agents: conversationAgents,
    remote: { runtimeId: () => originalRuntime().ownerIdentity().runtimeId,
      call: (input, authority, assertCurrent, signal) => originalRuntime().hostRoutes.callMoteGroupMember(input, authority, assertCurrent, signal) },
    ...(moteMain ? { main: moteMain } : {}),
    ...(content ? { files: content.moteGroupFiles } : {}),
    client: hostId => {
      if (hostId !== 'local') throw new AgentMuxError('The original built-in Group member Host is unavailable.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
      return originalRuntime().client
    }
  }) : undefined
  const moteDirectStore = options.store instanceof AgentMuxFileAgentSessionStore
    ? new MoteGroupStore(join(dirname(options.store.path), 'mote-direct.sqlite'), 'direct') : undefined
  const moteDirect = conversationAgents && moteMain && moteDirectStore
    ? createHostMoteDirect(createHostMoteGroups({
      store: moteDirectStore,
      agents: conversationAgents,
      main: moteMain,
      client: hostId => {
        if (hostId !== 'local') throw new AgentMuxError('The original private thread Host is unavailable.', 'CONTROL_UNAVAILABLE')
        return originalRuntime().client
      }
    }), { store: moteDirectStore, main: moteMain, readPeer: conversationAgents.readTarget, files: fileUploads,
      client: { readAgentSession: id => originalRuntime().client.readAgentSession(id),
        readMessage: input => originalRuntime().client.readMessage(input),
        enqueuePublishedMoteReport: (input, assertCurrent) => originalRuntime().client.enqueuePublishedMoteReport(input, assertCurrent) } }) : undefined
  if (content && automation) automation.progress.setMoteScheduleScope(target => content.moteTargets.readTarget(target))
  if (moteMain) automation?.progress.setScheduleMainReader(moteMain, userContext?.qualifyMain)
  if (moteDirect && moteGroups && moteMain && moteGroupStore && moteDirectStore) {
    const main = moteMain
    automation?.progress.setMoteWorkOwner({
      withRole: main.withRole,
      dispatch: (work, body, operationId, assertCurrent) => work.kind === 'group'
        ? moteGroups.dispatchWork(work, body, operationId, assertCurrent) : moteDirect.dispatchWork(work, body, operationId, assertCurrent),
      readHistory: (work, query, latest) => (work.kind === 'group' ? moteGroupStore : moteDirectStore).scheduledHistory(query, latest),
      owns: (mote, caller) => ownsMoteWork(main, originalRuntime().client, mote, caller)
    })
  }
  const spatialAgentControl = configurationPath ? createHostSpatialAgentControl({ configurationPath, spatial: spatialState, runtime: originalRuntime,
    agentMuxContext: async request => await goals?.contextForSpatialOpen(request) }) : undefined
  const automationAgents = createAutomationAgentOwner(() => originalRuntime().client)
  if (automation && options.store instanceof AgentMuxFileAgentSessionStore)
    automation.progress.setAutomationAgentOwner(automationAgents)
  if (automation && moteMain && content?.files && spatialAgentControl && options.store instanceof AgentMuxFileAgentSessionStore) {
    const files = content.files
    const resourceForSchedule = async (work: InternalScheduleThread) => {
      const state = await spatialState.read()
      const catalog = state && spatialCatalog(state.graph)
      if (work.kind === 'workspace') {
        const { spaceId, zoneId, expectedResource } = work.space
        const zone = catalog?.zones.find(zone => zone.zoneId === zoneId)
        if (!zone || zone.hostId !== 'local' || zone.hostId !== expectedResource.hostId ||
            zone.workspaceId !== expectedResource.workspaceId || zone.directoryPath !== expectedResource.workspacePath ||
            !catalog?.bindings.some(binding => binding.spaceId === spaceId && binding.zoneId === zoneId))
          throw new AgentMuxError('The original scheduled Space and execution directory are unconfirmed.', 'SCHEDULE_MIGRATION_TARGET_UNAVAILABLE')
        return { path: zone.directoryPath, executors: () => [] }
      }
      const mote = catalog?.spaces.find(space => space.spaceId === work.mote.spaceId && space.kind === 'mote')
      if (!mote || work.mote.zoneId !== homeZoneId(mote.spaceId) || !catalog?.bindings.some(binding =>
        binding.spaceId === mote.spaceId && binding.zoneId === work.mote.zoneId))
        throw new AgentMuxError('The original Mote home is unconfirmed. Its arrangement and history are retained.', 'MOTE_SCHEDULE_THREAD_UNCONFIRMED')
      const { source, mode } = await readMoteQuickModeSource(files, work.mote)
      const resource = source.resource
      if (!resource || resource.hostId !== 'local' || !resource.zonePath)
        throw new AgentMuxError('The original Mote directory is unconfirmed. Its arrangement and history are retained.', 'MOTE_SCHEDULE_THREAD_UNCONFIRMED')
      return { path: resource.zonePath, ...(mote.topicId ? { moteId:mote.topicId } : {}), executors: () => moteExecutorPriority(moteQuickModeDefaults(mode)) }
    }
    const threads = createMoteScheduleThreads({
      owners: { main: moteMain, agents: automationAgents },
      path: join(dirname(options.store.path), 'mote-schedule-threads.sqlite'),
      client: () => originalRuntime().client,
      resource: resourceForSchedule,
      async launch(work, operationId, executor, assertCurrent, inputEpoch) {
        const destination = work.kind === 'workspace' ? work.space : work.mote
        const recheck = async () => { await assertCurrent(); await resourceForSchedule(work) }
        const result = await spatialAgentControl({ operation: 'agent.open', schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
          requestId: operationId, content: { kind: 'new-agent', executorId: executor, ...(inputEpoch === undefined ? {} : { inputEpoch }) },
          destination: { spaceId: destination.spaceId, zoneId: destination.zoneId, newTab: true }, focus: false },
          { transport: 'unix', assertCurrent: recheck })
        if (result?.operation !== 'agent.open' || !result.agent || result.agent.createOperationId !== operationId || result.save.diskDurability !== 'confirmed')
          throw new AgentMuxError('The original Thread launch is unconfirmed. Inspect the same creation operation.', 'MOTE_SCHEDULE_THREAD_UNCONFIRMED')
        return result.agent.agentSessionId
      }
    })
    automation.progress.setMoteScheduleThreads(threads)
    userContext?.runner.start({threads,resource:resourceForSchedule})
    automation.progress.setOriginalScheduleSpaceReader(async target => {
      const source = await originalRuntime().client.inspectAgentCreation(target.agentSessionId)
      if (source.kind !== 'agent' || source.hostId !== target.hostId || source.providerId !== target.providerId ||
          source.workspacePath !== target.workspacePath)
        throw new AgentMuxError('The original schedule execution binding is unconfirmed.', 'SCHEDULE_THREAD_SCOPE_UNCONFIRMED')
      const state = await spatialState.read()
      const catalog = state && spatialCatalog(state.graph)
      const original = source.creation?.spatialIntent
      const tab = original && catalog?.tabs.find(tab => tab.tabId === original.tabId && tab.workspaceId === original.executionWorkspaceId)
      const zones = catalog?.zones.filter(zone => zone.hostId === target.hostId && zone.directoryPath === target.workspacePath &&
        (!original || zone.workspaceId === original.executionWorkspaceId) && (!tab || zone.zoneId === tab.zoneId)) ?? []
      const bindings = zones.flatMap(zone => catalog!.bindings.filter(binding => binding.zoneId === zone.zoneId).map(binding => ({ binding, zone })))
      if (bindings.length !== 1)
        throw new AgentMuxError('Choose the original Mote when creating this schedule. The Session does not have one confirmed execution Space.', 'SCHEDULE_THREAD_SCOPE_UNCONFIRMED')
      const { zone, binding } = bindings[0]!
      return { spaceId: binding.spaceId, zoneId: zone.zoneId,
        expectedResource: { hostId: target.hostId, workspaceId: zone.workspaceId, workspacePath: target.workspacePath } }
    })
  }
  const service = {
    spatialState,
    ...(moteGroups ? { moteGroups } : {}),
    ...(moteGroupMemberOrigin ? { moteGroupMemberOrigin: moteGroupMemberOrigin.call, moteGroupThreadBinding: moteGroupMemberOrigin.readThread } : {}),
    ...(moteDirect ? { moteDirect } : {}),
    ...(workspaceResources ? { spatialFolderDirectory: createHostFolderDirectoryOwner(workspaceResources,spatialState) } : {}),
    ...(configurationPath ? { spatialFolderResource: createHostFolderSpaceResource(configurationPath,workspaceResources) } : {}),
    hostTailcat: (hostId: string) => hostId === 'local' ? tailcat!.inspect() : undefined,
    hostTailcatKey: (input: Parameters<typeof prepareTailcatKey>[0], signal?: AbortSignal) => prepareTailcatKey(input, { ...(signal ? { signal } : {}),
      ...(options.prepareExecutionEnvironment ? { prepareEnvironment: options.prepareExecutionEnvironment } : {}) }),
    ...(options.hostConfiguration ? { hostConfiguration: options.hostConfiguration } : {}),
    ...(userContext ? { userContext: userContext.owner, automationHooks: userContext.automationHooks } : {}),
    ...(moteDialogue ? { moteDialogue } : {}),
    ...(moteQuickPreferences ? { moteQuickPreferences } : {}),
    ...(spatialAgentControl ? { spatialAgentControl } : {}),
    ...(mobileIncidents ? { clientIncidents: mobileIncidents.clientIncidents, mobileWebReports: mobileIncidents.mobileWebReports } : {}),
    ...(configurationPath ? { settingsResources: createHostSettingsResourceRead(configurationPath), appearance: createHostAppearanceObservation(configurationPath) } : {}),
    ...content,
    ...(automation ? { automation: createAutomationPort({ progress: automation.progress, store: automation.store,
      readLocalAgentDisplayNames: () => spatialState.readLocalAgentDisplayNames(),
      readAgentIdentity: id => originalRuntime().client.readAgentIdentity(id),
      ...(userContext && { readSharing: userContext.readSharing }) }),
      progress: { call: automation.progress.callProgress.bind(automation.progress) }, schedules: automation.progress, automaticInput: automation.automaticInput } : {}),
    ...(goals ? { goalControl: goals.execute, goalInputEpoch: goals.inputEpoch, goalParticipation: goals.participation, goalApproval: goals.approval, nameHistory: goals.nameHistory, goalChanges: goals.goalChanges,
      goalDelegations: { call: goals.goalDelegations.call.bind(goals.goalDelegations),
        ...(executionHosts?.ready ? { preparePlanSources: async () => {
          await executionHosts.ready!()
          return executionHosts.configurationIssue?.()
        } } : {}) } } : {}),
    snapshot: createHostSnapshotObservation(configurationPath, () => [...(runtime ? [{ hostId: 'local', client: runtime.client }] : []), ...(executionHosts?.clients() ?? [])],workspaceResources),
    spatialPresentation: createHostSpatialPresentation({ ...(configurationPath ? { configurationPath } : {}), ...(workspaceResources ? { resources: workspaceResources } : {}), clients: () => [...(runtime ? [{ hostId: 'local', client: runtime.client }] : []), ...(executionHosts?.clients() ?? [])] }),
    mobileAssets,
    mobileSnapshots,
    fileUploads,
    ...(agentLearning ? { agentLearning } : {}),
    ...(connectionOwner ? { connections: connectionOwner.connections,
      ...(connectionOwner.moteChat ? { moteChat: connectionOwner.moteChat } : {}),
      ...(connectionOwner.moteConnections ? { moteConnections: connectionOwner.moteConnections, motePreferences: connectionOwner.motePreferences } : {}) } : {}),
    operationSource: deviceAccess.operationSource,
    recordDeviceOperation: deviceAccess.recordDeviceOperation,
    deviceAdministration: createDeviceAdministration(getAuthority, mobileAccessState, (address, via) => {
      if (via === 'gateway') return outbound!.link()
      if (!offerUrl) throw new AgentMuxError(mobileState.message, 'CONTROL_UNAVAILABLE')
      return offerUrl(address)
    }),
    // desktopClient forwards the original managed credentials for independent authorization at Desktop.
    forwardPagePermissions: true as const,
    forwardSpatialMessages: true as const,
    forwardControl: async <M extends AgentMuxRpcMethod>(method: M, params: AgentMuxRpcParams<M>, context: AgentMuxRpcCallContext): Promise<AgentMuxRpcResult<M>> => {
      if (method === 'settings.hosts.ls') return rpcControlResult(method, { operation: 'settings.hosts.list',
        hosts: (await readHostSettingsHosts(configurationPath)).map(host => ({ ...host })) }) as AgentMuxRpcResult<M>
      if (method.startsWith('goal.') && method !== 'goal.focus' || method.startsWith('schedule.') || method.startsWith('agent.progress.') || method.startsWith('agent.automation.')) throw new AgentMuxError('The original background automation owner is unavailable. Retain the exact Goal, Session and operation; healthy manual input remains available.', 'CONTROL_UNAVAILABLE')
      if (method === 'space.mote.avatar.read') {
        if (!moteAvatars) throw new AgentMuxError('The original Mote configuration is unavailable on this Host. Saved appearances and healthy Agents are retained.', 'MOTE_AVATAR_SOURCE_UNCONFIRMED')
        const input = params as AgentMuxRpcParams<'space.mote.avatar.read'>
        return await moteAvatars.read(input.target, input.operationId) as AgentMuxRpcResult<M>
      }
      if (isConnectionMethod(method) || isMoteConnectionMethod(method) || isMoteChatMethod(method) ||
          ((method === 'space.mote.preferences.read' || method === 'space.mote.preferences.save') &&
            (params as AgentMuxRpcParams<'space.mote.preferences.read'>).kind === 'connection')) {
        throw new AgentMuxError('The original connection owner is not registered on this Host. Configure its original Host owner; existing Agents and client editing capabilities remain available.', 'CONTROL_UNAVAILABLE')
      }
      const desktop = await desktopClient(context)
      try { return await desktop.call(method, params, context.signal ? { signal: context.signal } : {}) }
      finally { await desktop.dispose() }
    },
    forwardSubscription: async <M extends AgentMuxRpcStreamMethod>(method: M, params: AgentMuxRpcStreamParams<M>, handlers: AgentMuxRpcSubscriptionOptions<M>, context: AgentMuxRpcCallContext) => {
      if (method === 'goal.watch') throw new AgentMuxError('The original Goal change owner is unavailable. Keep its last confirmed records and reconnect this reader.', 'CONTROL_UNAVAILABLE')
      if (method === 'connection.metadata.watch') throw new AgentMuxError('The original Channel metadata owner is not registered on this Host. Saved profiles and healthy Agents remain available.', 'CONTROL_UNAVAILABLE')
      const desktop = await desktopClient(context)
      try {
        const subscription = await desktop.subscribe(method, params, { ...handlers,
          ...(context.signal ? { signal: context.signal } : {}) })
        let closed = false
        return { ...subscription, dispose: async () => {
          if (closed) return; closed = true
          try { await subscription.dispose() }
          finally { await desktop.dispose() }
        } }
      } catch (error) { await desktop.dispose(); throw error }
    }
  }
  const mobilePort = options.mobilePort ?? 8443
  const initializeMobile = (port: number): Promise<void> => {
    if (initializingMobile) return initializingMobile
    if (closing || disposal || local) return Promise.resolve()
    initializingMobile = (async () => {
    if (options.store instanceof AgentMuxFileAgentSessionStore) {
      try {
        const owner = await getAuthority()
        if (closing) return
        const keyPair = await getDaemonKey()
        if (closing) return
        await observeOptional(mobileAssets.initialize(options.mobileBuildDirectory!))
        if (closing) return
        const endpointFor = (address: string) => new URL(`http://${address}:${local!.port}/`).host
        const linkFor = (address: string) => {
          const endpoint = endpointFor(address)
          const offer: ConnectionOffer = { v: 2, serverId: owner.hostId, daemonPublicKeyB64: exportPublicKey(keyPair.publicKey), relay: { endpoint, useTls: false } }
          return { offer, url: connectionLinkUrl(`http://${endpoint}/`, offer) }
        }
        const localOpening = startLocalRelay({ serverId: owner.hostId, port, route: (request, response) => {
          let path: URL
          try { path = new URL(request.url ?? '/', 'http://localhost') } catch { mobileAssets.route(request, response); return }
          if (path.pathname !== CONNECTION_METADATA_PATH) { mobileAssets.route(request, response); return }
          response.setHeader('Cache-Control', 'no-store'); response.setHeader('X-Content-Type-Options', 'nosniff'); response.setHeader('Referrer-Policy', 'no-referrer')
          if (request.method !== 'GET') { response.writeHead(405, { Allow: 'GET' }); response.end(); return }
          try {
            const target = new URL('http://' + request.headers.host)
            const interfaces = networkInterfaces()
            const current = Object.values(interfaces).flat().some(value => value?.family === 'IPv4' && value.address === target.hostname)
            if (!local || path.search || Number(target.port || 80) !== local!.port || target.username || target.password || target.pathname !== '/' || target.search || target.hash || !current) throw new Error('Original listener address is unavailable')
            const { offer } = linkFor(target.hostname)
            if (request.headers[CONNECTION_ROUTE_HEADER] === '1') {
              const gateway = outbound?.route()
              const alternateRelays: NonNullable<ConnectionOffer['alternateRelays']> = []
              if (gateway && (gateway.useTls || gateway.endpoint !== offer.relay.endpoint)) alternateRelays.push(gateway)
              for (const { address } of mobileLinkCandidates(interfaces, null)) {
                if (alternateRelays.length === MAX_ALTERNATE_RELAYS) break
                const endpoint = endpointFor(address)
                if (endpoint === offer.relay.endpoint || (endpoint === gateway?.endpoint && !gateway.useTls)) continue
                alternateRelays.push({ endpoint, useTls: false })
              }
              offer.alternateRelays = alternateRelays
            }
            response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify(offer))
          } catch { response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }); response.end('Original mobile connection description is unavailable.') }
        } })
        const localListener = await observeOptional(localOpening.then(async value => {
          if (closing) { await value.stop(); throw new AgentMuxError('The original Host closed before its local listener was acquired.', 'CONTROL_CANCELLED') }
          // Register ownership before resolving the optional observation, so
          // shutdown cannot pass this listener between acquisition and adoption.
          local = value; return value
        }))
        local = localListener
        if (closing) return
        const originalServer = runtime!.server
        offerUrl = async address => {
          const interfaces = networkInterfaces()
          const [route, labels] = await Promise.all([defaultRouteInterface(), interfacePortLabels(mobileLinkCandidates(interfaces, null).map(candidate => candidate.interface))])
          const candidates = mobileLinkCandidates(interfaces, route, labels)
          if (!candidates.length) throw new AgentMuxError('当前没有可用的局域网地址；Agent 会话仍可使用。', 'CONTROL_UNAVAILABLE')
          const chosen = address === undefined ? candidates[0]! : candidates.find(candidate => candidate.address === address)
          if (!chosen) throw new AgentMuxError('这个地址不是这台 Mac 当前的局域网地址；请从候选地址中选择。', 'INVALID_CONTROL_REQUEST')
          return { ...linkFor(chosen.address), candidates }
        }
        const logger: RelayLogger = { child: () => logger, info: () => {}, debug: () => {}, warn: () => {} }
        relay = startRelayTransport({ logger, serverId: owner.hostId, daemonKeyPair: keyPair,
          relayEndpoint: `127.0.0.1:${localListener.port}`, relayUseTls: false, createWebSocket: localListener.hostWebSocket,
          onState: state => { if (closing) return; mobileState = { state, message: state === 'connected' ? '手机连接已就绪' : state === 'starting' ? '正在连接，自动重试中' : '连接中断，自动重连中；原会话保留。' } },
          attachSocket: (socket, metadata) => attachAgentMuxRpcRelaySocket({ socket, ...(metadata ? { metadata } : {}), server: originalServer,
            authorize: async (publicKey, source) => {
              const device = await owner.authorizeKey(publicKey)
              const observation = owner.observe(device, local?.connectionInfo(source.relayConnectionId))
              return { principal: { kind: 'device', id: `${owner.hostId}:${device.deviceId}` }, signal: observation.signal,
                assertCurrent: () => owner.assertCurrentKey(device, publicKey), dispose: () => observation.dispose() }
            } }) })
      } catch (error) {
        if (closing) return
        await relay?.stop(); await local?.stop(); relay = undefined; local = undefined; offerUrl = undefined
        mobileState = { state: 'unavailable', message: deviceAccess.current()
          ? `手机连接暂不可用：${error instanceof Error ? error.message : String(error)}。原 Agent 会话可继续使用。`
          : '原设备身份文件无法读取；文件与 Agent 会话保留，请恢复原身份。' }
      }
    } else mobileState = { state: 'unavailable', message: '手机连接需要原持久化存储；现有 Agent 会话可继续使用。' }
    })().finally(() => { initializingMobile = undefined })
    return initializingMobile
  }
  try {
    // Reserve the public endpoint before constructing/loading any Core owner. A live old owner
    // is never displaced or adopted by speculative workflow probes.
    const externalInputAuthority = options.externalInputAuthority ?? connectionOwner?.authority
    runtime = await startHeadlessAgentMux({ inputResources: { inspect: identity => fileUploads.inspect(identity), read: (identity, maxBytes) => fileUploads.read?.(identity, maxBytes) ?? Promise.resolve(null) }, ...(options.prepareExecutionEnvironment ? { prepareExecutionEnvironment: options.prepareExecutionEnvironment } : {}), store: options.store, socketPath: path, shutdown: options.shutdown ?? closeResources,
      terminalReplyProfile: 'xterm_sixel_identity',
      recoverySources: [
        createDesktopStorageRecoverySource(() => desktopClient({ transport: 'unix' })),
        ...(options.store instanceof AgentMuxFileAgentSessionStore
          ? [createHostContextStorageRecoverySource(hostContextStorageDirectory(options.store.path))]
          : [])
      ],
      ...(options.relayGateway === undefined ? {} : { relayGateway: options.relayGateway }),
      meshEndpoint: deviceAccess.endpoint,
      ...(configurationPath ? { sessionExecutorConfiguration: (executorId: string) => readConfiguredExecutor(configurationPath, executorId) } : {}),
      ...(configurationPath ? { executorConfigurations: (id?: string) => readConfiguredExecutors(configurationPath, id) } : {}),
      ...(configurationPath ? { ownedWorkspaceRoots: workspacePath => moteOwnedWorkspaceRoots(configurationPath, workspacePath) } : {}),
      ...(configurationPath && content?.files ? { moteInputResolver: createHostMoteInputSource({configurationPath,spatial:spatialState,files:content.files}) } : {}),
      ...(executionHosts ? { coreClients: async (hostId?: string, read?: { signal?: AbortSignal | undefined }) => {
        if (hostId !== undefined && hostId !== 'local') {
          await observeRead(Promise.resolve().then(() => executionHosts.ready?.()), read?.signal)
          read?.signal?.throwIfAborted()
        }
        return executionHosts.clients(hostId)
      } } : {}),
      routeEdge: async edgeId => {
        await executionHosts?.ready?.()
        return configuredRouteEdge(hostId => executionHosts?.clients(hostId) ?? [], edgeId)
      },
      routeEdges: () => configuredRouteEdges(configurationPath),
      ...(options.providers ? { providers: options.providers } : {}), service,
      forwardingPeer: { authoritySocketPath: desktopPath, bindAuthority: async principal => principal.kind === 'device'
        ? await (await getAuthority()).bindForwardedDevice(principal) : undefined },
      capsuleAdapters: createCapsuleDesktopAdapters({ connect: context => desktopClient(context ?? { transport: 'unix' }) }),
      inputContextCaptureReader: options.inputContextCaptureReader ?? createDesktopInputContextCaptureReader({ desktopSocketPath: desktopPath, captureHostId: 'local', executionHostId: 'local' }),
      ...(externalInputAuthority ? { externalInputAuthority } : {}) })
    // The Core endpoint is already serving before this optional listener can accept a peer.
    content?.topicStorage.start()
    moteGroups?.start()
    moteDirect?.start()
    void outbound.start(runtime.server)
    void tailcat.start()
    void connectionOwner?.start(runtime).catch(error => process.emitWarning(
      `Starting the connector owner is unconfirmed: ${error instanceof Error ? error.message : String(error)}.`,
      { code: 'CONNECTION_START_UNCONFIRMED' }))
    await motePresence?.start()
    if (automation) void automation.progress.start().catch(error => process.emitWarning(`Starting original Automation is unconfirmed: ${error instanceof Error ? error.message : String(error)}. Saved arrangements and manual Agent input remain available.`, { code: 'AUTOMATION_UNCONFIRMED' }))
    if (goals) void goals.start().catch(error => process.emitWarning(`Starting original Goal automation is unconfirmed: ${error instanceof Error ? error.message : String(error)}. Goal records and manual Agent input remain available.`, { code: 'GOAL_AUTOMATION_UNCONFIRMED' }))
    if (mobilePort === false) mobileState = { state: 'unavailable', message: '这个本地 Host 未启用手机连接。' }
    else await initializeMobile(mobilePort)

  } catch (error) {
    try { await closeResources() }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Host startup failed and some resource releases are unconfirmed. Original Agent Runs are retained.') }
    throw error
  }
  const retryMobile = mobilePort === false ? undefined : setInterval(() => {
    if (!closing && !disposal && !local) void initializeMobile(mobilePort)
  }, 5000)
  retryMobile?.unref()

  return { client: runtime.client, hosted: runtime.hosted, server: runtime.server, mobileAccessState,
    /** The local Relay port once the phone page is served; tests reach the page on loopback with it. */
    mobilePort: () => local?.port ?? null, deviceAuthority: getAuthority, dispose(): Promise<void> {
    return disposal ??= (async () => { clearInterval(retryMobile); await closeResources() })()
  } }
}

export function agentMuxHostStore(path: string): AgentMuxFileAgentSessionStore {
  return new AgentMuxFileAgentSessionStore(path)
}

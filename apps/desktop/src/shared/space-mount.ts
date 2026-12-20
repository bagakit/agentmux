import type { AgentMuxSpaceCatalog, SpaceAuthorityRef, SpaceSnapshot, SpaceApply, SpaceApplyReceipt, SpaceWatch } from '@agentmux/core'
import type { FolderSpaceRegistration, FolderSpaceReceipt, FolderSpaceRegisterInput } from '@agentmux/core/space-folder'
import type { WorkspaceLayout, WorkbenchViewLayout } from '@agentmux/layout'
import type { SpaceSessionsOpening, SpaceSessionsObservation } from '@agentmux/core/space-sessions'
import { isSpaceMemberNativeWrite } from '@agentmux/core/space-member'

/** The fenced original Runtime lacks the bulk Agent location method. Detail is its Runtime ID. */
export const SOURCE_AGENT_LOCATIONS_UNSUPPORTED = 'SOURCE_AGENT_LOCATIONS_UNSUPPORTED'

/** Host ID is only this client's carrier. Every inner entity ID belongs to reference.runtimeId. */
export type SpaceMountSourceTarget = { hostId: string; expectedRuntimeId: string } | SpaceMountTarget
export type SpaceMountTarget = { hostId: string; reference: SpaceAuthorityRef }
export type SpaceMountRecord = SpaceMountTarget & { zoneId: string; workspaceId: string }
/** This client's presentation only; never included in source apply or local spatial commits. */
export type SpaceMountView = {
  composition: WorkspaceLayout
  tabLayouts: Record<string, WorkbenchViewLayout>
  selection: { tabId: string; regionId: string; groupId: string } | null
}
export type SpaceMountResources = {
  workspaceIssue?: string
  hostId: string; runtimeId: string; workspaces: import('@agentmux/core').AgentMuxRpcWorkspace[]
}
export type OriginalFolderSpace = {
  target: SpaceMountRecord
  resource: import('@agentmux/core/space-folder').FolderSpaceResource
}
export type OriginalFolderIndexEntry = {
  target: SpaceMountTarget
  resource: Pick<OriginalFolderSpace['resource'], 'name' | 'path' | 'hostId'>
}

/** Only bindings supplied by this original catalog or selected Space can identify a workspace. */
export function originalFolderSpaces(hostId: string, runtimeId: string,
  catalog: Pick<AgentMuxSpaceCatalog, 'spaces' | 'zones' | 'bindings'>): OriginalFolderSpace[] {
  const folders = new Map(catalog.spaces.filter(space => space.kind === 'folder').map(space => [space.spaceId, space]))
  const zones = new Map(catalog.zones.map(zone => [zone.zoneId, zone]))
  const result: OriginalFolderSpace[] = []
  for (const { spaceId, zoneId } of catalog.bindings) {
    const space = folders.get(spaceId), zone = zones.get(zoneId)
    if (!space || !zone?.directoryPath || zone.hostId !== space.hostId) continue
    result.push({
      target: { hostId, reference: { runtimeId, spaceId }, zoneId, workspaceId: zone.workspaceId },
      resource: { id: zone.workspaceId, hostId: space.hostId, path: zone.directoryPath, name: space.name, kind: zone.kind,
        ...(zone.directoryPath === space.directoryPath ? {} : { repoPath: space.directoryPath }), ...(zone.branch ? { branch: zone.branch } : {}) }
    })
  }
  return result
}

export type SpaceMountHostChoices = { runtimeId: string; hosts: Array<{ hostId: string; label: string; kind: 'local' | 'ssh'; runtimeId: string | null }> }
export type SourceAgentLocation = {
  space: AgentMuxSpaceCatalog['spaces'][number]
  zone: AgentMuxSpaceCatalog['zones'][number]
  tab: AgentMuxSpaceCatalog['tabs'][number]
  region: AgentMuxSpaceCatalog['regions'][number]
  position?: AgentMuxSpaceCatalog['locations'][number]
}
export type SourceAgentLocations = { runtimeId: string; locations: SourceAgentLocation[] }
export const sourcePositionKey = (value: NonNullable<SourceAgentLocation['position']>) =>
  JSON.stringify([value.spaceId, value.zoneId, value.workspaceId, value.displayWorkspaceId, value.groupId, value.tabId, value.regionId])

/** Join original catalog occurrences to the Source's own execution identities. */
export function sourceAgentLocations(catalog: AgentMuxSpaceCatalog, runtimeId: string, sessions: readonly string[]): SourceAgentLocations {
  const requested = new Set(sessions)
  const tabs = new Map(catalog.tabs.map(tab => [tab.tabId, tab]))
  const zones = new Map(catalog.zones.map(zone => [zone.zoneId, zone]))
  const spaces = new Map(catalog.spaces.map(space => [space.spaceId, space]))
  const bindings = new Map<string, string[]>()
  for (const { zoneId, spaceId } of catalog.bindings) {
    const bound = bindings.get(zoneId) ?? []
    bound.push(spaceId)
    bindings.set(zoneId, bound)
  }
  const placed = new Map<string, AgentMuxSpaceCatalog['locations']>()
  for (const position of catalog.locations) {
    const positions = placed.get(position.regionId) ?? []
    positions.push(position)
    placed.set(position.regionId, positions)
  }
  const locations = catalog.regions.flatMap(region => {
    if (region.kind !== 'agent' || !region.agentSessionId || !requested.has(region.agentSessionId) ||
        region.execution?.hostId !== 'local' || region.execution.runtimeId !== undefined && region.execution.runtimeId !== runtimeId) return []
    const tab = tabs.get(region.tabId), zone = tab?.zoneId ? zones.get(tab.zoneId) : undefined
    if (!tab?.regionIds.includes(region.regionId) || !zone || tab.workspaceId !== zone.workspaceId) return []
    return (bindings.get(zone.zoneId) ?? []).flatMap(spaceId => {
      const space = spaces.get(spaceId)
      if (!space || space.kind === 'container') return []
      const positions = placed.get(region.regionId)?.filter(position => position.tabId === tab.tabId && position.spaceId === spaceId &&
        position.zoneId === zone.zoneId && position.workspaceId === zone.workspaceId)
      return positions?.length ? positions.map(position => ({ space, zone, tab, region, position })) : [{ space, zone, tab, region }]
    })
  })
  return { runtimeId, locations }
}
export type SpaceMountMethods = {
  readMember: { input: SpaceMountMemberTarget; result: import('./contracts').SessionSnapshot }
  projectTerminal: { input: import('./project-terminal.js').ProjectTerminalIntent; result: { operationId: string; runId: string } }
  resources: { input: { hostId: string }; result: SpaceMountResources }
  folderAppearance: {
    input: (SpaceMountTarget & { resourceHostId: string; repoPath: string })
      | { hostId: string; workspaceId: string; repoPath: string; expectedRuntimeId?: string }
    result: { kind: 'repository' | 'directory'; icon: string | null; glyph?: string }
  }
  pathStyle: { input: { hostId: string; expectedRuntimeId?: string }; result: { runtimeId: string; home: string; copyPathsAsAbsolute?: boolean } }
  meshAccessFingerprint: { input: Record<string, never>; result: string }
  meshSpaceIndex: { input: { hostId: string }; result: OriginalFolderIndexEntry[] }
  meshFolders: { input: { hostId: string }; result: OriginalFolderSpace[] }
  linkedMote: { input: import('./linked-mote').LinkedMoteAddress; result: import('./linked-mote').LinkedMoteSource }
  linkedMoteAvatar: { input: SpaceMountTarget & { avatar: import('./linked-mote').LinkedMoteAvatarTarget }; result: import('@agentmux/core/mote-avatar-write').MoteAvatarRead['image'] }
  agentLocations: { input: { hostId: string; expectedRuntimeId?: string; agentSessionIds: string[]; position?: AgentMuxSpaceCatalog['locations'][number] }; result: SourceAgentLocations }
  hostChoices: { input: SpaceMountSourceTarget; result: SpaceMountHostChoices }
  describe: { input: SpaceMountSourceTarget & Pick<import('@agentmux/core/agent-open-contract').AgentOpenParams['agent.open.describe'], 'execution' | 'executionOnly'>; result: import('@agentmux/core/agent-open-contract').AgentOpenDescription }
  skills: { input: SpaceMountSourceTarget & { selection: import('@agentmux/core').AgentMuxRpcParams<'skill.preview'> }; result: import('@agentmux/core').AgentMuxRpcResult<'skill.preview'> }
  routeChoices: { input: SpaceMountSourceTarget; result: import('@agentmux/core/host-route').HostRouteChoices }
  routeExecutors: { input: SpaceMountSourceTarget & { agentTarget: import('@agentmux/core/host-route').HostRouteAgentTarget; executorId?: string; view?: 'outpost'; checkAvailability?: true }; result: import('@agentmux/core/host-route').HostRouteExecutors }
  register: { input: { hostId: string; registration: FolderSpaceRegisterInput }; result: FolderSpaceReceipt }
  inspectRegistration: { input: { hostId: string; registration: FolderSpaceRegistration }; result: import('@agentmux/core/space-folder').FolderSpaceRegistrationInspection | null }
  snapshot: { input: SpaceMountTarget; result: SpaceSnapshot }
  apply: { input: SpaceMountTarget & { edit: SpaceApply }; result: SpaceApplyReceipt }
  closeLocations: { input: SpaceMountTarget & { member: import('./source-workbench-close').SourceWorkbenchCloseMember }; result: import('./source-workbench-close').SourceWorkbenchCloseLocations }
  close: { input: import('./source-workbench-close').SourceWorkbenchCloseCall; result: import('./source-workbench-close').SourceWorkbenchCloseResult }
  executors: { input: SpaceMountSourceTarget & { agentHostId: string; executorId?: string; view?: 'outpost'; checkAvailability?: true }; result: import('@agentmux/core').AgentMuxRpcResult<'settings.executors.discover'> }
  open: { input: SpaceMountTarget & { request: import('@agentmux/core').AgentMuxRpcParams<'agent.open'> }; result: import('@agentmux/core').AgentMuxRpcResult<'agent.open'> }
  inspect: { input: SpaceMountTarget & { requestId: string }; result: import('@agentmux/core').AgentMuxRpcResult<'space.inspect'> }
  continueExecution: { input: SpaceMountTarget & { execution: import('@agentmux/core').AgentExecutionReference }; result: { agentSessionId: string; createOperationId: string } }
  memberNameInspect: { input: SpaceMountTarget & { name: import('@agentmux/core/name-control').NameControlParams['space.member.name.inspect'] }; result: import('@agentmux/core/name-control').NameObservation }
  memberNameChange: { input: SpaceMountTarget & { name: import('@agentmux/core/name-control').NameControlParams['space.member.name.change'] }; result: import('@agentmux/core/name-control').NameChangeResult }
  agentNameInspect: { input: { hostId: string; expectedRuntimeId: string; name: import('@agentmux/core/name-control').NameControlParams['agent.name.inspect'] }; result: import('@agentmux/core/name-control').NameObservation }
  agentNameChange: { input: { hostId: string; expectedRuntimeId: string; name: import('@agentmux/core/name-control').NameControlParams['agent.name.change'] }; result: import('@agentmux/core/name-control').NameChangeResult }
}
export type SpaceMountWatch = SpaceMountTarget & { after?: SpaceWatch['after'] }
export type SpaceMountEvent = { type: 'snapshot'; snapshot: SpaceSnapshot } | { type: 'error'; error: { code: string; message: string } }
export type SpaceMountSessionsEvent = { type: 'observation'; observation: SpaceSessionsObservation } | { type: 'error'; error: { code: string; message: string } }
export type SpaceMountPort = {
  member(input: SpaceMountMemberTarget | SpaceMountSessionTarget | import('./project-terminal.js').ProjectTerminalMember, listener: (event: SpaceMountMemberEvent) => void, signal?: AbortSignal): Promise<SpaceMountMemberSurface>
  reading(input: SpaceMountReadingTarget, listener: (event: SpaceMountMemberEvent) => void, signal?: AbortSignal): Promise<SpaceMountReadingSurface>
  call<M extends keyof SpaceMountMethods>(method: M, input: SpaceMountMethods[M]['input'], signal?: AbortSignal): Promise<SpaceMountMethods[M]['result']>
  watch(input: SpaceMountWatch, listener: (event: SpaceMountEvent) => void, signal?: AbortSignal): Promise<{ initial: SpaceSnapshot; dispose(): void }>
  sessions(input: SpaceMountTarget, listener: (event: SpaceMountSessionsEvent) => void, signal?: AbortSignal): Promise<{ initial: SpaceSessionsOpening; dispose(): void }>
}
export const SPACE_MOUNT_EVENT = 'spaceMounts:event'
export const SPACE_MOUNT_SESSIONS_EVENT = 'spaceMounts:sessionsEvent'
export type SpaceMountPreloadApi = {
  member(input: SpaceMountMemberRoute | import('./project-terminal.js').ProjectTerminalMember, listener: (event: SpaceMountMemberEvent) => void, context?: { onAbort?: (cancel: () => void) => () => void }): Promise<import('./contracts').SessionInputOperationResult<SpaceMountPreloadMemberSurface>>
  call<M extends keyof SpaceMountMethods>(method: M, input: SpaceMountMethods[M]['input'], context?: { onAbort?: (cancel: () => void) => () => void }): Promise<import('./contracts').SessionInputOperationResult<SpaceMountMethods[M]['result']>>
  watch(input: SpaceMountWatch, listener: (event: SpaceMountEvent) => void, context?: { onAbort?: (cancel: () => void) => () => void }): Promise<import('./contracts').SessionInputOperationResult<{ initial: SpaceSnapshot; dispose(): void }>>
  sessions(input: SpaceMountTarget, listener: (event: SpaceMountSessionsEvent) => void, context?: { onAbort?: (cancel: () => void) => () => void }): Promise<import('./contracts').SessionInputOperationResult<{ initial: SpaceSessionsOpening; dispose(): void }>>
}
/** A client key is scoped; raw entity IDs never become another Core's local identity. */
export const spaceMountKey = (reference: SpaceAuthorityRef) => JSON.stringify([reference.runtimeId, reference.spaceId])

/** One viewing surface; inner identities always remain at their original Core. */
export type SpaceMountMemberTarget = { hostId: string; target: import('@agentmux/core/space-member').SpaceMemberTarget }
export type SpaceMountReadingTarget = { hostId: string; target: import('@agentmux/core/space-member').SpaceMemberReadingTarget }
export type SpaceMountSessionTarget = { hostId: string; target: import('@agentmux/core/space-member').SpaceMemberSessionTarget }
export type SpaceMountMemberRoute = { hostId: string; target: import('@agentmux/core/space-member').SpaceMemberRoute }
export type SpaceMountMemberIdentity = { id: string; hostId: string }
export type SpaceMountInputImageRetention = { upload: import('@agentmux/core/files').FileUploadIdentity; observation: 'confirmed' | 'unavailable'; issue?: { code?: string; message: string } }
/** An obtained effect or resource receipt must reach its owner even after
 * cancellation. The reader takes custody before deciding whether to present. */
export function spaceMountMemberCallHasReceipt(method: string, result: SpaceMountMemberMethods[keyof SpaceMountMemberMethods]['result']): boolean {
  if (method === 'conversationWatch') return Boolean((result as SpaceMountMemberMethods['conversationWatch']['result']).readerId)
  if (method === 'conversationRead' || method === 'conversationChanges') {
    const page = result as SpaceMountMemberMethods['conversationRead']['result']
    return page.update !== 'unchanged' && Boolean(page.window?.view ?? page.window?.replay)
  }
  return method === 'conversationRelease' || method === 'write' || method === 'paste' || method === 'resize' ||
    method === 'retainImage' || isSpaceMemberNativeWrite(method)
}
export type MemberConversationEvent = import('@agentmux/core/conversation').ConversationObservation | { kind: 'closed' }
export type SpaceMountMemberEvent =
  | { type: 'session'; session: import('./contracts').SessionSnapshot }
  | { type: 'runtime'; event: import('./contracts').RuntimeEvent }
  | { type: 'conversation'; readerId: string; observation: MemberConversationEvent }
  | { type: 'observation-error'; error: { code: string; message: string } }
  | { type: 'error'; error: { code: string; message: string } }
export type SpaceMountMemberMethods = {
  retainImage: { input: { bytes: Uint8Array; mimeType: string }; result: SpaceMountInputImageRetention }
  'file.upload.inspect': { input: import('@agentmux/core/files').FileUploadIdentity; result: import('@agentmux/core/files').FileUploadResult }
  inputEpoch: { input: Record<string, never>; result: string | null }
  skills: { input: Record<string, never>; result: import('@agentmux/core').AgentSkill[] }
  read: { input: Record<string, never>; result: import('./contracts').SessionSnapshot }
  history: { input: { input: Omit<import('@agentmux/core').AgentSessionHistoryReadInput, 'hostId' | 'agentSessionId'> }; result: import('@agentmux/core').AgentSessionHistoryReadPage }
  historyResource: { input: { input: import('@agentmux/core').AgentSessionHistoryResourceRequest }; result: import('@agentmux/core').AgentSessionHistoryResourceReadResult }
  inputMailbox: { input: { input: Omit<import('@agentmux/core/agent-input-mailbox').AgentInputMailboxRead, 'agentSessionId'> }; result: import('@agentmux/core/agent-input-mailbox').AgentInputMailboxPage }
  conversationRead: { input: { input: Omit<import('@agentmux/core/conversation').ConversationTimelineReadInput, 'hostId' | 'agentSessionId'> }; result: import('@agentmux/core/conversation').AgentConversationReadPage }
  conversationCheckpoint: { input: { input: Omit<import('@agentmux/core/conversation').ConversationCheckpointInput, 'hostId' | 'agentSessionId'> }; result: import('@agentmux/core/conversation').ConversationCheckpointPage }
  conversationChanges: { input: { input: Omit<import('@agentmux/core/conversation').ConversationChangesInput, 'hostId' | 'agentSessionId'> }; result: import('@agentmux/core/conversation').ConversationChangesPage }
  conversationRelease: { input: { viewId: string }; result: import('@agentmux/core/conversation').ConversationViewReleaseResult }
  conversationWatch: { input: { readerId: string; view?: string }; result: import('@agentmux/core/conversation').ConversationWatchOpening & { readerId: string } }
  conversationUnwatch: { input: { readerId: string }; result: void }
  attach: { input: { afterByte: number; reading?: import('./contracts').TerminalReadingRequest }; result: import('./contracts').TerminalAttachResult }
  refreshAttachment: { input: { attachmentId: string | null; afterByte: number }; result: import('./contracts').TerminalAttachResult }
  replay: { input: { attachmentId: string; afterByte: number; throughByte?: number }; result: import('./contracts').SessionReplayResult }
  detach: { input: { attachmentId: string }; result: void }
  resize: { input: { attachmentId: string; cols: number; rows: number }; result: { cols: number; rows: number } | null }
  write: { input: { data: import('@agentmux/core').AgentMuxRunInputData; source: import('@agentmux/core').AgentMuxAgentWriteInput['source']; observation?: import('@agentmux/core/control').InputObservationReference }; result: void }
  paste: { input: { text: string; terminalData: string; observation?: import('@agentmux/core/control').InputObservationReference }; result: void }
  inspectInteraction: { input: { operationId: string }; result: import('@agentmux/core').AgentMuxInteractionOperationReceipt | null }
} & { [M in import('@agentmux/core').AgentProgressMethod]: { input: import('@agentmux/core').AgentProgressParams[M]; result: import('@agentmux/core').AgentProgressResults[M] } }
  & { [M in import('@agentmux/core/space-member').SpaceMemberNativeMailMethod]: { input: import('@agentmux/core').AgentMuxRpcParams<M>; result: import('@agentmux/core').AgentMuxRpcResult<M> } }
export type SpaceMountMemberSurface = {
  initial: SpaceMountMemberIdentity
  call<M extends keyof SpaceMountMemberMethods>(method: M, input: SpaceMountMemberMethods[M]['input'], signal?: AbortSignal): Promise<SpaceMountMemberMethods[M]['result']>
  dispose(): void | Promise<void>
}
export type SpaceMountReadingMethods = Pick<SpaceMountMemberMethods, 'conversationRead' | 'conversationCheckpoint' | 'conversationChanges' | 'conversationRelease' | 'conversationWatch' | 'conversationUnwatch' | 'history' | 'historyResource' | 'inputMailbox' | 'skills' | 'inputEpoch' | 'agent.progress.list' | import('@agentmux/core/space-member').SpaceMemberNativeMailMethod>
export type SpaceMountReadingSurface = Pick<SpaceMountMemberSurface, 'initial' | 'dispose'> & {
  call<M extends keyof SpaceMountReadingMethods>(method: M, input: SpaceMountReadingMethods[M]['input'], signal?: AbortSignal): Promise<SpaceMountReadingMethods[M]['result']>
}
/** AbortSignal belongs to Renderer; only functions cross the isolated bridge. */
export type SpaceMountPreloadMemberSurface = Omit<SpaceMountMemberSurface, 'call'> & {
  call<M extends keyof SpaceMountMemberMethods>(method: M, input: SpaceMountMemberMethods[M]['input'], context?: { onAbort?: (cancel: () => void) => () => void }): Promise<SpaceMountMemberMethods[M]['result']>
}
export const SPACE_MOUNT_MEMBER_EVENT = 'spaceMounts:memberEvent'

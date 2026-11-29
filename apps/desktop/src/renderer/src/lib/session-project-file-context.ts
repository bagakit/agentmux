import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { goalDiscussionGoalsForRecipient, readGoalDiscussionBinding, resolveGoalDiscussionBinding } from '@agentmux/host/goal-discussion-bindings'
import { groupIds, regionIds, type WorkspaceLayout } from '@agentmux/layout'
import type { AppConfig, SessionSnapshot } from '../../../shared/contracts'
import { directoryIdentity, workspaceZoneId, type SpaceZoneBindings, type SpatialRequestBinding } from '../../../shared/space-addresses'
import { SCRATCH_WORKSPACE_ID, scratchTopicIdFromWorkspacePath, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import type { DemandRecord } from './global-demand-board'
import { goalProjectContext, type GoalProjectContext } from '@agentmux/host/goal-project-context'
import type { FileOpenPlacement } from './file-workbench-state'
import type { OpenHttpLinkOrigin } from './open-destination'
import { sessionPresentationById } from './session-presentation'
import { scratchTopicsForWorkspace, type ScratchTopicsSnapshot } from './scratch-topic-snapshots'
import { zoneContext } from './space-agent-control'
import { workbenchNavigationCatalog, workbenchNavigationTabs } from './workbench-navigation-catalog'
import { workspaceRootForPath, type WorkbenchTab } from './workbench-tabs'
import { sessionResourceContext } from './session-resource-context'

type Facts = {
  config: AppConfig | null
  localHome: string
  demands: Readonly<Record<string, DemandRecord>>
  sessions: readonly SessionSnapshot[]
  tabs: Readonly<Record<string, WorkbenchTab>>
  layouts: Readonly<Record<string, WorkspaceLayout>>
  spaceZoneBindings: SpaceZoneBindings
  spatialRequests: Record<string, SpatialRequestBinding>
  scratchTopicSnapshots: Readonly<Record<string, ScratchTopicsSnapshot>>
  topicCategories?: import('@agentmux/core/control').TopicCategory[]
  projectGroups?: import('@agentmux/core/control').AgentMuxProjectGroupFact[]
}

export type SessionProjectFileContext = {
  kind: 'session' | 'goal' | 'unassigned' | 'unconfirmed'
  workspaceRoot: string
  homeDir: string
  /** Exact registered file owner; an address may have more than one client registration. */
  workspaceId?: string
  /** File owner address prefix when the parsing root is a Topic's physical directory. */
  pathPrefix?: string
  goalId?: string
  project?: GoalProjectContext
  placement?: FileOpenPlacement
  issue?: string
}

export function sessionFileResourcePath(context: SessionProjectFileContext, path: string): string {
  return context.pathPrefix ? `${context.pathPrefix}/${path}` : path
}

const NO_GOALS: readonly string[] = []

/** One Pane's current parsing scope. It makes no claim about earlier messages' origins. */
export function createSessionProjectFileContextSelector(sessionId: string, origin: OpenHttpLinkOrigin, readGraph: () => AgentMuxSpatialGraph | null) {
  let seenGoal = false
  let previous: SessionProjectFileContext | undefined
  let previousKey = ''
  let projectConfig: AppConfig | null | undefined
  let assignedProjectId: string | null | undefined
  let project: GoalProjectContext | null = null
  let metadataInputs: readonly unknown[] | undefined
  let originalSpace: FileOpenPlacement['space'] | undefined
  let topicDirectory: { root: string; prefix: string } | undefined
  let relatedInputs: readonly unknown[] | undefined
  let goalAssociation: { resources: AgentMuxSpatialGraph['resources']; hostId: string; agentSessionId: string; ids: readonly string[] } | undefined
  function goalIdsFor(session: SessionSnapshot | undefined, graph: AgentMuxSpatialGraph | null) {
    if (!graph || session?.kind !== 'agent') {
      goalAssociation = undefined
      return NO_GOALS
    }
    const { hostId, agentSessionId } = session.control
    if (goalAssociation?.resources === graph.resources && goalAssociation.hostId === hostId &&
      goalAssociation.agentSessionId === agentSessionId) return goalAssociation.ids
    // The occurrence is fixed by this selector and the spatial owner replaces its resource table.
    const ids = goalDiscussionGoalsForRecipient(graph, {
      ...(origin.tabId ? { tabId: origin.tabId } : {}), ...(origin.regionId ? { regionId: origin.regionId } : {}),
      hostId, agentSessionId })
    goalAssociation = { resources: graph.resources, hostId, agentSessionId, ids }
    seenGoal ||= ids.length > 0
    return ids
  }
  function select(state: Facts): SessionProjectFileContext {
    const session = sessionPresentationById(state.sessions).get(sessionId), graph = readGraph()
    const ids = goalIdsFor(session, graph)
    const goalId = ids.length === 1 ? ids[0] : undefined
    const goal = goalId ? state.demands[goalId] : undefined
    const navigationTabs = workbenchNavigationTabs(state.tabs)
    // Runtime clocks, status and unrelated timelines do not alter a file resource.
    // Return before walking layout/Workspace metadata or serializing the result.
    const inputs = [state.config, state.localHome, ids, goal?.projectId, graph, navigationTabs, state.layouts,
      state.spaceZoneBindings, state.spatialRequests, state.scratchTopicSnapshots,
      state.topicCategories, state.projectGroups, session?.id, session?.kind,
      session?.hostId, session?.control.hostId, session?.workspacePath, session?.control.run.runId,
      session?.kind === 'agent' ? session.toolExecution?.bindingId : undefined,
      session?.kind === 'agent' ? session.toolExecution?.resourceHostId : undefined,
      session?.kind === 'agent' ? session.toolExecution?.workspacePath : undefined,
      session?.kind === 'agent' ? session.workPlacement?.resourceHostId : undefined]
    if (previous && relatedInputs && inputs.every((input, index) => input === relatedInputs![index])) return previous
    relatedInputs = inputs
    let canonical = false
    if (graph && goalId) {
      try { const binding = readGoalDiscussionBinding(graph, goalId); if (binding) { resolveGoalDiscussionBinding(graph, binding); canonical = true } } catch { /* Retain the known Goal context as unconfirmed. */ }
    }
    const tab = origin.tabId ? state.tabs[origin.tabId] : undefined
    const region = origin.regionId ? tab?.regions[origin.regionId] : undefined
    const tabWorkspace = state.config?.workspaces.find(workspace => workspace.id === tab?.workspaceId)
    const binding = session?.kind === 'agent' ? session.toolExecution : undefined
    const boundResource = binding ? sessionResourceContext(state.config, session, undefined, tabWorkspace?.id) : undefined
    const originalRoot = !binding && session ? workspaceRootForPath(state.config, session) : undefined
    const registeredResources = originalRoot && session && session.hostId === session.control.hostId
      ? state.config?.workspaces.filter(workspace => workspace.hostId === session.hostId &&
        workspace.path.replace(/[/\\]+$/u, '') === originalRoot.replace(/[/\\]+$/u, '')) ?? []
      : []
    // A moved Tab identifies the display. The Session's original Host and cwd qualify its files.
    const regionWorkspaceId = region?.kind === 'agent' || region?.kind === 'terminal' ? region.workspaceId : undefined
    const originalResource = registeredResources.find(workspace => workspace.id === regionWorkspaceId) ??
      registeredResources.find(workspace => workspace.id === tabWorkspace?.id) ??
      (registeredResources.length === 1 ? registeredResources[0] : undefined)
    const scratchResource = session && tabWorkspace?.id === SCRATCH_WORKSPACE_ID &&
      tabWorkspace.hostId === session.hostId && session.hostId === session.control.hostId ? tabWorkspace : undefined
    const resourceWorkspace = binding ? boundResource?.workspace : originalResource ?? scratchResource
    const layout = state.layouts[origin.workspaceId]
    const group = layout?.groups.find(candidate => candidate.id === origin.tabGroupId)
    const occurrence = Boolean(origin.sessionId === sessionId && group?.tabOrder.includes(origin.tabId ?? '') &&
      layout && group && groupIds(layout.root).includes(group.id) &&
      tab && origin.regionId && regionIds(tab.layout.root).includes(origin.regionId) &&
      (region?.kind === 'agent' || region?.kind === 'terminal') && region.sessionId === sessionId)
    if (projectConfig !== state.config || assignedProjectId !== goal?.projectId) {
      projectConfig = state.config
      assignedProjectId = goal?.projectId
      project = goalId && goal ? goalProjectContext(state.config, goal.projectId) : null
    }
    let issue: string | undefined
    if (seenGoal) {
      issue = ids.length > 1 ? 'More than one Goal refers to this PMO Tab.'
        : !goal ? 'The Goal association for this PMO Tab is unavailable.'
        : !canonical || !occurrence || !session ? 'The original PMO Region, execution Host, Session or display occurrence is unconfirmed.'
        : goal.projectId && !project ? 'The associated Project, Workspace or Host is unconfirmed.' : undefined
    }
    if (!seenGoal) {
      const topics = scratchTopicsForWorkspace(state.scratchTopicSnapshots, resourceWorkspace)
      const inputs = [state.config, navigationTabs, state.layouts, state.spaceZoneBindings, topics,
        state.spatialRequests, state.topicCategories, state.projectGroups,
        resourceWorkspace, session?.id, session?.hostId, session?.workspacePath, session?.control.run.runId, occurrence,
        binding?.bindingId, binding?.resourceHostId, binding?.workspacePath,
        session?.kind === 'agent' ? session.workPlacement?.resourceHostId : undefined]
      if (!metadataInputs || inputs.some((input, index) => input !== metadataInputs![index])) {
        metadataInputs = inputs
        originalSpace = undefined
        topicDirectory = undefined
        if (occurrence && session && resourceWorkspace && (binding || resourceWorkspace.hostId === session.hostId) && tab) {
          // Directory facts own this mapping. The Scratch container is not the physical
          // root of a Topic/Mote, and optional sidecar reads do not change that identity.
          if (!binding && resourceWorkspace.id === SCRATCH_WORKSPACE_ID) {
            const topicId = scratchTopicIdFromWorkspacePath(resourceWorkspace.path, session.workspacePath, topics)
            const topic = topics?.find(item => item.id === topicId)
            const prefix = topic && scratchTopicLogicalPath(resourceWorkspace, topic)
            if (prefix) topicDirectory = { root: session.workspacePath, prefix }
          }
          const spatialState = { config: state.config, tabs: state.tabs, layouts: state.layouts,
            spaceZoneBindings: state.spaceZoneBindings, spatialRequests: state.spatialRequests,
            ...(state.topicCategories ? { topicCategories: state.topicCategories } : {}),
            ...(state.projectGroups ? { projectGroups: state.projectGroups } : {}) }
          const catalog = workbenchNavigationCatalog(spatialState, topics)
          const originalTab = resourceWorkspace.id === tabWorkspace?.id ? catalog.tabs.find(candidate => candidate.tabId === tab.id) : undefined
          const zone = catalog.zones.find(candidate => candidate.zoneId === originalTab?.zoneId)
          const confirmed = zone?.workspaceId === resourceWorkspace.id && zone.hostId === resourceWorkspace.hostId &&
            catalog.locations.some(location => location.zoneId === zone.zoneId && location.workspaceId === resourceWorkspace.id &&
              location.displayWorkspaceId === origin.workspaceId && location.groupId === origin.tabGroupId &&
              location.tabId === tab.id && location.regionId === origin.regionId)
          if (zone && confirmed) {
            try {
              const spaceId = zoneContext({ ...spatialState, sessions: [] }, topics ?? [], zone)
              if (!tab.space || tab.space.zoneId === zone.zoneId && tab.space.spaceId === spaceId) {
                originalSpace = { zoneId: zone.zoneId, spaceId }
              }
            } catch { /* Keep the original resource and prose visible while its context is unconfirmed. */ }
          }
          if (resourceWorkspace.id !== tabWorkspace?.id && (binding || resourceWorkspace.id !== SCRATCH_WORKSPACE_ID)) {
            const spaceId = directoryIdentity(resourceWorkspace.hostId, resourceWorkspace.repoPath ?? resourceWorkspace.path)
            originalSpace = { spaceId, zoneId: workspaceZoneId(spaceId, resourceWorkspace.id) }
          }
        }
      }
    }
    const sessionPlacement: FileOpenPlacement | undefined = !seenGoal && occurrence && session &&
      resourceWorkspace && (binding || resourceWorkspace.hostId === session.hostId) && originalSpace
      ? { displayWorkspaceId: origin.workspaceId, space: originalSpace,
          resource: { hostId: resourceWorkspace.hostId, path: resourceWorkspace.path } }
      : undefined
    if (!seenGoal && !sessionPlacement) issue = boundResource?.issue ?? 'The original Session file resource, Space or display occurrence is unconfirmed.'
    const kind = seenGoal ? issue ? 'unconfirmed' : project ? 'goal' : 'unassigned' : issue ? 'unconfirmed' : 'session'
    const root = kind === 'goal' ? project!.path : kind === 'session' && session
      ? binding?.workspacePath ?? topicDirectory?.root ?? originalRoot ?? '' : ''
    const workspaceId = kind === 'session' ? resourceWorkspace?.id : undefined
    const pathPrefix = kind === 'session' ? topicDirectory?.prefix : undefined
    const hostId = kind === 'goal' ? project!.hostId : binding ? boundResource?.address?.hostId : session?.hostId
    const hosts = state.config?.hosts.filter(host => host.id === hostId) ?? []
    const homeDir = hosts.length === 1 && hosts[0]?.kind === 'local' ? state.localHome : ''
    const key = JSON.stringify([kind, workspaceId, goalId, goal?.projectId, project, root, pathPrefix, homeDir, issue,
      session?.id, session?.hostId, session?.workspacePath, occurrence, sessionPlacement])
    if (previous && key === previousKey) return previous
    previousKey = key
    previous = {
      kind, workspaceRoot: root, homeDir,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(pathPrefix ? { pathPrefix } : {}),
      ...(goalId ? { goalId } : {}),
      ...(kind === 'goal' ? { project: project!, placement: {
        displayWorkspaceId: origin.workspaceId,
        space: { spaceId: directoryIdentity(project!.hostId, project!.repoPath),
          zoneId: workspaceZoneId(directoryIdentity(project!.hostId, project!.repoPath), project!.workspaceId) },
        resource: { hostId: project!.hostId, path: project!.path }
      } } : {}),
      ...(kind === 'session' && sessionPlacement ? { placement: sessionPlacement } : {}),
      ...(issue ? { issue } : {})
    }
    return previous
  }
  return Object.assign(select, {
    observeAssociation(state: Facts, lookup: 'retain' | 'release' = 'retain'): void {
      const session = sessionPresentationById(state.sessions).get(sessionId)
      goalIdsFor(session, session?.kind === 'agent' ? readGraph() : null)
      // A scoped reader may not hear about the next unrelated resource table.
      if (lookup === 'release') goalAssociation = undefined
      // Event-driven consumers keep the last semantic result, not the old topology inputs.
      relatedInputs = undefined
      metadataInputs = undefined
      projectConfig = undefined
    }
  })
}

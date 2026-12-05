import type { AgentMuxFocusContextReference } from '@agentmux/core/focus-control'
import type { WorkfaceClickTiming } from '../lib/renderer-event-clock'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import type { FocusContextAccess } from '../lib/focus-context-access'
import { spaceMountKey } from '../../../shared/space-mount'
import { originalSourceEntryForSelection } from '../lib/original-space-navigation'
import { useFocusSources } from '../lib/use-focus-sources'
import { useSourceWorkbenchClose } from '../hooks/useSourceWorkbenchClose'
import { SourceCloseFeedback } from './AgentOperationFeedback'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { SpaceSourceReaders } from './SpaceSourceReaders'
import { FocusScanActions } from './FocusScanActions'
import { CollaborationMapSearchInput, type MapSearchOption } from './CollaborationMapSearchInput'
import { scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { agentRegionExecution, agentRegionLocationsKnown, currentCoreSpatialGraph, useAppStore, type AppState } from '../store'
import { useShallow } from 'zustand/react/shallow'
import { changedTimelineIds } from '../lib/session-timeline-patch'
import { shallow } from 'zustand/shallow'
import { createFocusProjectionSelector, agentContextForSession, retainedFocusContext, type FocusContext } from '../lib/focus-context'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { focusAgentCreations, focusSelectedCreations } from '../lib/focus-agent-creations'
import { collaborationSubjectKey } from '../lib/agent-collaboration'
import { AgentCollaborationMap } from './AgentCollaborationMapEntry'
import { rememberFocusCardPlacement } from './FocusCardConnections'
import { FocusCardRelations } from './FocusCardRelations'
import { createFocusCardViewport, FocusContextCards } from './FocusContextCards'
import { useFocusHierarchy } from '../lib/use-focus-hierarchy'
import { deriveFocusProjectLanes, deriveRetainedFocusProjects, focusProjectMembers, retainedFocusProjectVisits, isRecentFocusProject, focusWorkspaceProject, focusProjectKey, focusLaneProjectKey, focusLanesByContext, type FocusProjectLane } from '../lib/focus-project-lanes'
import { useFocusHistorySources } from '../lib/focus-history-sources'
import { tabForFocusedSession, type ExecutionFocusPresentation } from '../lib/focus-tab-projection'
import { FocusUnplacedSession } from './FocusUnplacedSession'
import { AttentionRequestPanel } from './AttentionRequestPanel'
import { SessionObservationRegions } from './SessionObservationRegions'
import { AgentTopologySummary } from './AgentTopologySummary'
import { FocusProjectLanes, FocusRetainedProjects } from './FocusProjectLanes'
import { FocusProjectLauncherButton, useFocusProjectLauncher } from './FocusProjectLauncher'
import { FocusSavedHistory } from './FocusSavedTaskRow'
import { FocusScanLaneContent } from './FocusScanLaneContent'
import { FocusWorkfaceControls, FocusWorkfaces, type FocusWorkfaceFilter, type FocusWorkfaceOpen } from './FocusWorkfaces'
import type { FocusWorkfaceKind } from '../lib/focus-workfaces'
import { filterFocusScanLanes, focusScanPreferenceKey, focusScanProjectKey, focusTopicContextKey, type FocusTopicHeading } from '../lib/focus-collection-lanes'
import { useFocusCollectionLanes } from '../lib/use-focus-collection-lanes'
import { useFocusCardOrder, type FocusGroupChanges } from '../lib/use-focus-card-order'
import { useFocusProjectOrder, type FocusProjectOrder } from '../lib/use-focus-project-order'
import { FocusGroupDiscussion } from './FocusGroupDiscussion'
import { focusVisitTimes, focusQuietProject } from '../lib/focus-attention'
import { focusLaneOrigins, type FocusSourceType } from '../lib/focus-lane-origin'
import { EMPTY_FOCUS_FILTERS, FOCUS_FILTER_STATES, focusInteractionTime, focusMatchesProject, focusMatchesState, focusMatchesTypes, type FocusFilters as FocusFilterSelection, type FocusStateFilter } from '../lib/focus-filters'
import { FocusFilters } from './FocusFilters'
import { FocusActiveFiltersBar } from './FocusActiveFiltersBar'
import { readSurveyItems, surveyItemLocations } from '../lib/survey-exploration-name'
import { effectiveSurveyOrganization } from '../lib/survey-list'
import { focusCardColumnWidth, focusCardTrackHeight, type FocusLaneMetrics } from '../lib/focus-lane-layout'
import { resolveFocusReplyLines, resolveFocusTopicPresentation } from '../../../shared/focus-preferences'
import { focusSelectionStyle } from '../lib/focus-selection-style'
import { FocusToolbar } from './FocusToolbar'
import { FocusPinnedAgents } from './FocusPinnedAgents'
import { EMPTY_FOCUS_AGENT_PINS, FOCUS_AGENT_PIN_SCOPE, focusLanePinEntries, focusAgentPinScope, originalFocusPinGroups, resolveFocusAgentPins, type FocusAgentPinGroup } from '../lib/focus-agent-pins'
import { FocusHistorySearch } from './FocusHistorySearch'
import { useFocusHistorySearch } from '../lib/use-focus-history-search'
import { createFocusGoalLinksSelector } from '../lib/focus-goal-links'
import { FocusSearchLocations, focusSearchResultName, groupFocusSearchLocations } from './FocusSearchLocations'
import { focusSearchCatalog, focusSearchContextKey, searchFocus } from '../lib/focus-search'
import { FocusSourceStatus } from './FocusSourceStatus'
import { projectRailNavigation } from '../lib/workspace-projects'
import { RecentFocusTimeline } from './RecentFocusTimeline'
import type { RevealConversationItem } from '../lib/mailbox-message-navigation'
import { requestPmoTeamsTopicFloatingOpen, readPmoTeamsTopicFloatingState } from '../lib/pmo-teams-topic-floating'
import { executionFocusSessionId, focusLaneForSession } from '../lib/agent-focus'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { sameWorkbenchProjectionSelection } from '../lib/workbench-projection'
import { agentSessionPresentationIndex, sessionPresentationById, uniqueSessionPresentation } from '../lib/session-presentation'
import { sourceRegionProjectionReference, workspaceForSession, workspaceTopicForSession } from '../lib/workbench-tabs'
import { useWorkbenchTabRecord, useWorkbenchTabNameMetadata, useWorkbenchTabSessions } from '../lib/workbench-session-subscriptions'
import { originalSessionNameMetadata } from '../lib/session-name-metadata'
import { workbenchTabDisplayName } from '../lib/workbench-tab-presentation'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { topicSpaceIconTarget } from '../lib/space-object-appearance'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { WorkspaceWorkbench } from './WorkspaceWorkbench'
import { WorkbenchPresentationContext, type WorkbenchViewTargets } from '../lib/workbench-presentation'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import { groupIds, regionIds } from '@agentmux/layout'
import { createFocusContextIdentitySelector, focusContextAtRegion } from '../lib/focus-context-identity'
import { workbenchNavigationTabs } from '../lib/workbench-navigation-catalog'
import { createFocusListActivity, focusListActivityKey } from '../lib/focus-list-activity'
import { FocusListActivityContext, FocusListActivitySource } from './FocusCommunicationFeedback'

const ThemeActionSearchIcon = semanticIconComponent('action.search')
const ClearSearchIcon = semanticIconComponent('action.close')
const DisclosureIcon = semanticIconComponent('navigation.disclosure')
const ConversationSearchIcon = semanticIconComponent('object.conversation')
const ThemeObjectTeamIcon = semanticIconComponent('object.team')
const WorkfacesIcon = semanticIconComponent('object.tab')
const ExpandMapIcon = semanticIconComponent('layout.close-right')
const RestoreWorkspaceIcon = semanticIconComponent('layout.open-right')
const TaskScanIcon = semanticIconComponent('object.clipboard')
const NO_WORKFACE_WORKSPACES = [] as const
const inactive = () => () => {}
const MOTE_COORDINATION_DEFAULT_LIMIT = 6
const COORDINATION_BUCKET_RANK: Record<FocusContext['bucket'], number> = { attention: 0, working: 1, results: 2, idle: 3 }
type FocusSearchSegment = 'contexts' | 'locations' | 'history'
type FocusSearchTaskItem = { kind: 'mote'; key: string; id: string } | { kind: 'execution'; key: string; context: FocusContext; scanId: string }


function FocusLocationChoice({ reference, workspaceName, groupIndex, onSelect }: {
  reference: WorkbenchProjectionSelection
  workspaceName: string
  groupIndex: number
  onSelect: () => void
}) {
  const tab = useAppStore(state => state.tabs[reference.tabId])
  const regionIndex = tab ? regionIds(tab.layout.root).indexOf(reference.regionId) : -1
  const sessions = useWorkbenchTabSessions(tab)
  const sessionNameMetadata = useWorkbenchTabNameMetadata(tab)
  const names = useWorkbenchTabRecord('agentNames', tab)
  const timelines = useWorkbenchTabRecord('timelines', tab)
  return <Button type="button" className="focus-location-choice" onClick={onSelect}
    title={`${reference.displayWorkspaceId} / ${reference.groupId} / ${reference.tabId} / ${reference.regionId}`}>
    <strong>{tab ? workbenchTabDisplayName(tab, sessions, names, timelines, sessionNameMetadata) : 'Original work surface'}</strong>
    <small>{workspaceName}{' · '}{groupIndex >= 0 ? `Group ${groupIndex + 1}` : 'Original Group'}
      {' · '}{regionIndex >= 0 ? `Region ${regionIndex + 1}` : 'Original Region'}</small>
  </Button>
}

export function GlobalFocusSurface({ presentation, currentReference = null, directoryIssue = null, viewTargets, regionOnly, onToggleRegion, workspaceOpen, mapExpanded = false, onMapExpandedChange, onCloseWorkspace, onSelectContext, onSelectCard, onSelectLocation, onOpenWorkface, visible: hostVisible = true }: {
  visible?: boolean
  workspaceOpen?: boolean
  mapExpanded?: boolean
  onMapExpandedChange?: (expanded: boolean) => void
  onCloseWorkspace?: (() => void) | undefined
  onSelectContext?: ((id: string, reference?: WorkbenchProjectionSelection) => boolean | void) | undefined
  onSelectCard?: ((id: string, click: WorkfaceClickTiming) => void) | undefined
  onSelectLocation?: ((reference: WorkbenchProjectionSelection) => boolean | void) | undefined
  onOpenWorkface?: FocusWorkfaceOpen | undefined
  presentation?: ExecutionFocusPresentation
  /** A verified view of the common main choice, independent of the Reader's MRU. */
  currentReference?: import('../lib/workbench-projection').WorkbenchProjectionSelection | null | undefined
  regionOnly?: boolean | undefined
  onToggleRegion?: (() => void) | undefined
  directoryIssue?: string | null
  viewTargets?: WorkbenchViewTargets
} = {}) {
  const surfaceVisible = useAppStore(state => state.mainSurface === 'agents')
  const mapMode = useAppStore(state => state.focusView === 'map')
  const mapTarget = useAppStore(state => state.collaborationMapTarget)
  const addressingVisible = hostVisible && surfaceVisible
  const workspaceVisible = addressingVisible && !mapExpanded
  const visible = addressingVisible && !mapMode
  const [mapAddress, setMapAddress] = useState<string | null>(null)
  const [mapReading, setMapReading] = useState<HTMLDivElement | null>(null)
  const [mapTools, setMapTools] = useState<HTMLDivElement | null>(null)
  const [mapLocate, setMapLocate] = useState<{ agentId: string; token: object }>()
  useEffect(() => {
    if (addressingVisible && mapMode && !mapTarget) useAppStore.getState().openCollaborationMap()
  }, [addressingVisible, mapMode, mapTarget])
  const { panel: projectLauncher, open: openProjectLauncher, dismiss: dismissProjectLauncher, back: returnFromProjectLauncher } =
    useFocusProjectLauncher(onOpenWorkface ? reference => onOpenWorkface(reference, 'tab') : onSelectLocation)
  const openWorkface = useCallback<FocusWorkfaceOpen>((reference, level) => {
    const opened = onOpenWorkface?.(reference, level)
    if (opened !== false) dismissProjectLauncher()
    return opened
  }, [onOpenWorkface, dismissProjectLauncher])
  const [showWorkfaceScan, setWorkfaceScan] = useState(false)
  const workfaceScan = showWorkfaceScan && !mapMode
  const [workfaceKinds, setWorkfaceKinds] = useState<FocusWorkfaceKind[]>([])
  const workfaceScrollTop = useRef(0)
  const workfaceSearchRef = useRef<HTMLInputElement>(null)
  const taskScanVisible = visible && !workfaceScan
  const taskSearchVisible = addressingVisible && !workfaceScan
  const groupPinPreferences = useAppStore(useShallow(state => Object.fromEntries(Object.entries(state.pinnedItems)
    .filter(([scope]) => scope === FOCUS_AGENT_PIN_SCOPE || scope.startsWith(`${FOCUS_AGENT_PIN_SCOPE}:`)))))
  const [query, setQuery] = useState('')
  const workfaceFilter = useMemo<FocusWorkfaceFilter>(() => ({ query, kinds: workfaceKinds }), [query, workfaceKinds])
  const changeWorkfaceFilter = useCallback((next: FocusWorkfaceFilter) => {
    setQuery(next.query)
    setWorkfaceKinds(next.kinds)
  }, [])
  const trimmedQuery = query.trim()
  const [filters, setFilters] = useState<FocusFilterSelection>(EMPTY_FOCUS_FILTERS)
  const [, invalidateInteractionClock] = useState(0)
  const [cardOrderRevision, setCardOrderRevision] = useState(0)
  const [inspectingFilters, setInspectingFilters] = useState(false)
  const [allTimelineProjects, setAllTimelineProjects] = useState(false)
  const toggleTimelineProjects = useCallback(() => setAllTimelineProjects(value => !value), [])
  const changeFilters = (next: FocusFilterSelection) => {
    if (filters.projects.length && !next.projects.length) setAllTimelineProjects(false)
    setFilters(next)
  }
  const filtering = Boolean(trimmedQuery || filters.projects.length || filters.states.length || filters.types.length || filters.interactionMinutes !== undefined)
  const contextSelector = useMemo(createFocusProjectionSelector, [])
  const {contexts: ordinaryRows, laneContexts: ordinaryLaneContexts, coordinationContexts, pmoAttention} = useAppStore(state => contextSelector(state, addressingVisible, trimmedQuery ? 'full' : 'metadata', filtering || inspectingFilters))
  const [sourceChoices, setSourceChoices] = useState<{ locations: FocusContextAccess['locations']; choose(location: FocusContextAccess['locations'][number]): void } | null>(null)
  const chooseSourceLocation = useCallback((request: NonNullable<typeof sourceChoices>) => {
    dismissProjectLauncher(); setSourceChoices(request)
  }, [dismissProjectLauncher])
  const observedProjectLanes = useRef<readonly FocusProjectLane[]>([])
  const recordSourceFocus = useCallback((context: import('../lib/focus-context').FocusContext) => {
    const memberships = observedProjectLanes.current.filter(lane => lane.contextRefs.some(ref => ref.hostId === context.hostId && ref.id === context.id))
    const project = memberships.length === 1 ? memberships[0] : undefined
    useAppStore.getState().focusExecutionSession(context.id, undefined, { navigate: false, identity: {
      name: context.name, kind: context.kind, providerId: context.providerId, hostId: context.hostId, workspacePath: context.workspacePath,
      ...(context.access ? { source: context.access.identity } : {}),
      ...(project ? { project: { id: project.projectId, name: project.name } } : {})
    } })
  }, [])
  const sourceClose = useSourceWorkbenchClose()
  const sourceFacts = useFocusSources({ visible: addressingVisible, contexts: ordinaryRows, onFocusContext: recordSourceFocus, onChooseLocation: chooseSourceLocation,
    onCloseOriginal: sourceClose.requestOriginal, ...(onSelectLocation ? { onSelectLocation } : {}) })
  const executionRows = useMemo(() => [...ordinaryRows, ...sourceFacts.contexts], [ordinaryRows, sourceFacts.contexts])
  const selectedSourceKey = useAppStore(state => {
    const choice = state.workbenchSpaceSelection, tab = choice?.tabId ? state.tabs[choice.tabId] : undefined
    return tab?.source ? spaceMountKey(tab.source.reference) : tab ? null : originalSourceEntryForSelection(state)?.key ?? null
  })
  const sourceChoice = useAppStore(state => state.workbenchSpaceSelection)
  const tabs = useAppStore(state => workbenchNavigationTabs(state.tabs))
  const sourceRegion = useAppStore(state => {
    const choice = state.workbenchSpaceSelection
    return choice?.tabId && choice.regionId ? sourceRegionProjectionReference(state.tabs[choice.tabId]?.regions[choice.regionId]) : undefined
  })
  const sourceSelection = useMemo(() => {
    if (!selectedSourceKey || !sourceChoice?.tabId || !sourceChoice.regionId) return null
    const source = tabs[sourceChoice.tabId]?.source
    if (!source || !sourceRegion || spaceMountKey(source.reference) !== selectedSourceKey) return null
    const selected = { tabId: source.tabId, regionId: sourceRegion.regionId }
    for (const context of executionRows) {
      const access = context.access ?? sourceFacts.aliases.get(focusContextIdentityKey(context.hostId, context.id))
      const location = access?.locations.find(location => spaceMountKey(location.source.reference) === selectedSourceKey && location.tabId === selected.tabId && location.regionId === selected.regionId)
      if (access && location) return { context, access, location }
    }
    return null
  }, [selectedSourceKey, sourceChoice, sourceRegion, tabs, executionRows, sourceFacts.aliases])
  const goalLinksSelector = useMemo(createFocusGoalLinksSelector, [])
  const goalLinks = useAppStore(state => goalLinksSelector(state, visible))
  const config = useAppStore((state) => state.config)
  const workfaceLauncherKeys = useMemo(() => new Set(projectRailNavigation(config?.workspaces ?? []).projects.map(project => project.id)), [config?.workspaces])
  const activeWorkspaceId = useAppStore(state => state.activeWorkspaceId)
  const timelineProject = useMemo(() => {
    if (!config || selectedSourceKey) return null
    const resource = projectRailNavigation(config.workspaces).projects.flatMap(project => project.workspaces).find(workspace => workspace.id === activeWorkspaceId)
    return resource ? focusWorkspaceProject(resource, config) : null
  }, [config, activeWorkspaceId, selectedSourceKey])
  const timelineProjectScope = useMemo(() => {
    const projects = filters.projects.length ? filters.projects : !allTimelineProjects && timelineProject ? [timelineProject] : []
    return { projects, label: projects.length ? projects.map(project => project.name).join(' or ') : 'All projects' }
  }, [filters.projects, allTimelineProjects, timelineProject])
  const replyLines = resolveFocusReplyLines(config?.focus?.replyLines)
  const topicPresentation = resolveFocusTopicPresentation(config?.focus?.topicPresentation)
  const topicSnapshots = useAppStore(state => state.scratchTopicSnapshots)
  const spaceObjectIcons = useAppStore(state => state.spaceObjectIcons)
  const reminderId = taskScanVisible && !filtering ? pmoAttention[0] : undefined
  const reminderLocation = useAppStore(useShallow(state => {
    // Resolve the same presentation as openMoteContext, including repeated IDs.
    const session = reminderId === undefined ? undefined : sessionPresentationById(state.sessions).get(reminderId)
    return session ? { hostId: session.hostId, workspacePath: session.workspacePath } : null
  }))
  const moteIdentity = useMemo(() => {
    const { workspace, topicId } = reminderLocation
      ? workspaceTopicForSession(config, reminderLocation, scratchTopicsForConfig(config, topicSnapshots))
      : { workspace: undefined, topicId: null }
    const topic = topicId && scratchTopicsForWorkspace(topicSnapshots, workspace)?.find(item => item.id === topicId)
    const target = workspace && topic && !topic.readError ? topicSpaceIconTarget(workspace, topic) : null
    const key = target?.key
    return { name: topic && !topic.readError ? topic.title || 'Mote' : 'Mote', icon: key ? spaceObjectIcons[key] ?? null : null, avatarWorkspaceId: target?.avatarTarget?.workspaceId, avatarTopicId: target?.avatarTarget?.topicId, avatarObjectKey: key }
  }, [reminderLocation, config, topicSnapshots, spaceObjectIcons])
  const layouts = useAppStore(state => state.layouts)
  const selectedId = useAppStore((state) => executionFocusSessionId(state.agentFocus))
  const selectedMoteId = useAppStore(state => state.agentFocus.pmo.sessionId)
  const agentReveal = useAppStore(state => state.focusAgentReveal)
  const revealRequestId = agentReveal?.requestId
  useEffect(() => { if (revealRequestId) setWorkfaceScan(false) }, [revealRequestId])
  const revealSessions = useAppStore(useShallow(state => !agentReveal ? [] :
    (agentSessionPresentationIndex(state.sessions).get(agentReveal.agentSessionId) ?? []).filter(session =>
      session.control.hostId === agentReveal.hostId && session.control.agentSessionId === agentReveal.agentSessionId &&
      (agentReveal.presentationSessionId === undefined || session.id === agentReveal.presentationSessionId))))
  const finishReveal = useAppStore(state => state.finishFocusAgentReveal)
  const clearReveal = useAppStore(state => state.clearFocusAgentReveal)
  const [revealName, revealNameMetadata] = useAppStore(useShallow(state => agentReveal
    ? [state.agentNames[agentReveal.presentationSessionId ?? agentReveal.agentSessionId], originalSessionNameMetadata(state.sessionNameMetadata, agentReveal)] as const
    : [undefined, undefined] as const))
  const projection = presentation?.projection ?? null
  const selectedTab = projection?.selection.length === 1 ? tabs[projection.selection[0]!.tabId] ?? null : null
  const activeSurface = projection?.selection[0] && selectedTab?.regions[projection.selection[0].regionId]
  const shownSessionId = activeSurface && (activeSurface.kind === 'agent' || activeSurface.kind === 'terminal') ? activeSurface.sessionId : null
  const currentSurface = currentReference && tabs[currentReference.tabId]?.regions[currentReference.regionId]
  const currentContext = sourceSelection?.context ?? (currentSurface && (currentSurface.kind === 'agent' || currentSurface.kind === 'terminal') && currentReference
    ? focusContextAtRegion(executionRows.filter(context => context.id === currentSurface.sessionId), currentReference, agentRegionExecution) : null)
  const showWorkspace = Boolean(projectLauncher || sourceChoices) || (workspaceOpen ?? Boolean(sourceSelection || projection || presentation?.unselected || presentation?.issue || selectedId))
  // Closing the workspace retains execution focus. Only recovery without a location
  // and the unprojected observation view consume that Session here.
  const showSessionDetails = showWorkspace && !projectLauncher && !sourceChoices && !projection && !directoryIssue
    && (presentation?.issue ? !presentation.references.length : !presentation?.unselected)
  // Hiding keeps the original disclosure and any pending refresh mounted. Resume
  // observation with the current Store snapshot when the workspace returns.
  const detailId = showSessionDetails ? selectedId : null
  const readSession = () => detailId ? uniqueSessionPresentation(useAppStore.getState().sessions, detailId) : null
  const selectedSession = useSyncExternalStore(workspaceVisible && detailId ? useAppStore.subscribe : inactive, readSession, readSession)
  const selectedSessionIds = useMemo(() => selectedId ? [selectedId] : [], [selectedId])
  // A Session Core still lists, with no Region occurrence at all: the reachable recovery is to give it one.
  // Placing it starts, stops, resumes and sends nothing; its own Region then owns any recovery.
  const placeless = presentation?.issue ? selectedSession : null
  const executionHistory = sourceFacts.history
  const focusVisits = useMemo(() => focusVisitTimes(executionHistory), [executionHistory])
  const cardPresentation = useMemo(() => ({ active: taskScanVisible, retainedRegionId: null }), [taskScanVisible])
  const catalogue = useFocusHistorySources(addressingVisible, undefined, Boolean(trimmedQuery || mapMode || agentReveal))
  const originalGraph = useAppStore(currentCoreSpatialGraph)
  const creation = useMemo(() => focusAgentCreations(catalogue.sources, executionRows, config?.hosts, sourceFacts.runtimeByHost, originalGraph),
    [catalogue.sources, executionRows, config?.hosts, sourceFacts.runtimeByHost, originalGraph])
  const focusPmoSession = useAppStore(state => state.focusPmoSession)
  const storedFocusExecutionSession = useAppStore((state) => state.focusExecutionSession)
  const executionTargets = useRef({ contexts: sourceFacts.contexts, aliases: sourceFacts.aliases, ordinaryRows })
  executionTargets.current = { contexts: sourceFacts.contexts, aliases: sourceFacts.aliases, ordinaryRows }
  const focusExecutionSession = useCallback((id: string, reference?: WorkbenchProjectionSelection, click?: WorkfaceClickTiming) => {
    dismissProjectLauncher()
    clearReveal()
    const source = executionTargets.current.contexts.find(context => context.id === id)?.access
    if (source && !reference) { source.select(); return }
    const aliases = executionTargets.current.aliases.get(focusContextIdentityKey(executionTargets.current.ordinaryRows.find(context => context.id === id)?.hostId ?? '', id))
    if (!reference && aliases) {
      const current = useAppStore.getState()
      const hasOriginalPosition = workbenchSelectionCatalog(current).locations.some(location => {
        const region = current.tabs[location.tabId]?.regions[location.regionId]
        return (region?.kind === 'agent' || region?.kind === 'terminal') && region.sessionId === id
      })
      if (!hasOriginalPosition) { aliases.select(); return }
    }
    if (click && onSelectCard) onSelectCard(id, click)
    else if (onSelectContext) onSelectContext(id, reference)
    else storedFocusExecutionSession(id, reference, { placeRunning: !directoryIssue })
  }, [clearReveal, onSelectContext, onSelectCard, storedFocusExecutionSession, directoryIssue, dismissProjectLauncher])
  const selectCardExecutionSession = useCallback((id: string, click?: WorkfaceClickTiming) =>
    { setMapAddress(null); focusExecutionSession(id, undefined, click) }, [focusExecutionSession])
  const selectTimelineContext = useCallback((context: FocusContext, click?: WorkfaceClickTiming) => {
    if (context.access) { dismissProjectLauncher(); clearReveal(); context.access.select(); return }
    focusExecutionSession(context.id, undefined, click)
  }, [clearReveal, focusExecutionSession, dismissProjectLauncher])
  const openPinnedAgent = useCallback((context: FocusContext, click?: WorkfaceClickTiming) => {
    if (!context.access) {
      const state = useAppStore.getState(), original = sessionPresentationById(state.sessions).get(context.id)
      if (!context.control || original?.kind !== 'agent' || original.control.hostId !== context.control.hostId ||
          original.control.agentSessionId !== context.control.agentSessionId) {
        state.reportError(new Error('This pinned Agent is unavailable. Its shortcut and your current work are kept.'), { kind: 'indeterminate' })
        return
      }
    }
    selectTimelineContext(context, click)
  }, [selectTimelineContext])
  const openPlaceless = useCallback((id: string) => {
    // The original placement owner selects the new occurrence and reports its own refusal;
    // the notice and this action stay available when it declines.
    clearReveal(); useAppStore.getState().selectSession(id, undefined, { keepSurface: true })
  }, [clearReveal])
  const revealedContext = useMemo(() => {
    if (!agentReveal) return null
    if (revealSessions.length > 1) return null
    const session = revealSessions[0]
    if (session) {
      const context = executionRows.find(row => row.hostId === session.hostId && row.id === session.id)
      if (context) return { context, lane: 'execution' as const }
      const { workspace, topicId } = workspaceTopicForSession(config, session, scratchTopicsForConfig(config, topicSnapshots))
      return { context: agentContextForSession(session, undefined, revealName, workspace, topicId, revealNameMetadata?.promptTitle),
        lane: focusLaneForSession(topicId, scratchTopicsForWorkspace(topicSnapshots, workspace)) }
    }
    const sources = catalogue.sources.filter(source => source.hostId === agentReveal.hostId && source.agentSessionId === agentReveal.agentSessionId)
    return sources.length === 1 ? { context: retainedFocusContext(sources[0]!, revealName, revealNameMetadata), lane: null } : null
  }, [agentReveal, revealSessions, executionRows, config, topicSnapshots, catalogue.sources, revealName, revealNameMetadata])
  const handledReveal = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!agentReveal?.pending) return
    if (!visible) { finishReveal(agentReveal.requestId); return }
    if (handledReveal.current === agentReveal.requestId) return
    if (!revealedContext) {
      if (catalogue.available || catalogue.error) { handledReveal.current = agentReveal.requestId; finishReveal(agentReveal.requestId) }
      return
    }
    handledReveal.current = agentReveal.requestId
    // Reading a retained or coordination Context must not write execution history.
    if (revealedContext.lane === 'execution') storedFocusExecutionSession(revealedContext.context.id, undefined, { navigate: false })
    else if (revealedContext.lane === 'pmo') focusPmoSession(revealedContext.context.id)
  }, [agentReveal, visible, revealedContext, catalogue.available, catalogue.error, finishReveal, storedFocusExecutionSession, focusPmoSession])
  const revealFocusRecord = useCallback<RevealConversationItem>(async (itemRef, routeHostId = itemRef.hostId) => {
    const result = await useAppStore.getState().revealConversationItem(itemRef, routeHostId, focusExecutionSession)
    if (result.kind === 'unavailable') useAppStore.getState().reportError(new Error(result.message), { kind: 'indeterminate' })
    return result
  }, [focusExecutionSession])
  useEffect(() => {
    if (!visible) useAppStore.getState().conversationRevealIntent?.complete({ kind: 'cancelled' })
  }, [visible])
  useEffect(() => () => { useAppStore.getState().conversationRevealIntent?.complete({ kind: 'cancelled' }) }, [])
  const [manualSegment, setManualSegment] = useState<FocusSearchSegment | null>(null)
  const [moteCollapsed, setMoteCollapsed] = useState(false)
  const [moteExpanded, setMoteExpanded] = useState(false)
  useEffect(() => { setManualSegment(mapMode ? 'contexts' : null) }, [trimmedQuery, workfaceScan, mapMode, mapTarget])
  useEffect(() => { setMoteExpanded(false) }, [trimmedQuery, filters])
  const copySearchLink = useCallback((uri: string) => copyTextToClipboard(uri, error => useAppStore.getState().reportError(error)), [])
  const historySearch = useFocusHistorySearch(query, taskSearchVisible, catalogue.sources)
  const historyOpen = Boolean(historySearch.result)
  const historyOrigin = useRef<HTMLButtonElement | null>(null)
  const restoreHistoryFocus = useRef(false)
  const [requestId, setRequestId] = useState<string | null>(null)
  const [historyWindowRequest, setHistoryWindowRequest] = useState<{ at: number; sequence: number }>()
  const [workspaceRatio, setWorkspaceRatio] = useState(0.618)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const hasHistorySources = useRef(false)
  const startHistorySearch = (trigger?: HTMLButtonElement) => {
    historyOrigin.current = trigger ?? null
    if (trimmedQuery) setManualSegment('history')
    historySearch.start()
  }
  const closeHistorySearch = () => {
    restoreHistoryFocus.current = true
    const wasScoped = historySearch.result?.input.agentSessionId !== undefined
    historySearch.close()
    if (manualSegment === 'history' && !wasScoped && !hasHistorySources.current) setManualSegment(null)
  }
  useLayoutEffect(() => {
    if (historyOpen || !restoreHistoryFocus.current) return
    restoreHistoryFocus.current = false
    const trigger = historyOrigin.current
    historyOrigin.current = null
    if (trigger?.isConnected && !trigger.closest('[hidden]')) trigger.focus({ preventScroll: true })
    else searchRef.current?.focus({ preventScroll: true })
  }, [historyOpen])
  const clearLocalFilters = () => {
    historySearch.retainForLocalQuery('')
    setQuery(''); setFilters(EMPTY_FOCUS_FILTERS); setAllTimelineProjects(false)
    searchRef.current?.focus()
  }
  const closeWorkspace = () => {
    if (projectLauncher) { returnFromProjectLauncher(); return }
    setSourceChoices(null); onCloseWorkspace?.(); (workfaceScan ? workfaceSearchRef : searchRef).current?.focus()
  }
  const focusLayoutRef = useRef<HTMLDivElement | null>(null)
  const resizingFocusRef = useRef(false)
  const adjustWorkspaceRatio = (next: number) => setWorkspaceRatio(Math.min(0.76, Math.max(0.38, next)))
  useEffect(() => {
    if (!workspaceVisible) return
    const onPointerMove = (event: PointerEvent) => {
      if (!resizingFocusRef.current || !focusLayoutRef.current) return
      const rect = focusLayoutRef.current.getBoundingClientRect()
      if (rect.width <= 0) return
      adjustWorkspaceRatio((rect.right - event.clientX) / rect.width)
    }
    const stop = () => { resizingFocusRef.current = false; document.body.style.cursor = ''; document.body.style.userSelect = '' }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    return () => { stop(); window.removeEventListener('pointermove', onPointerMove); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop); window.removeEventListener('blur', stop) }
  }, [workspaceVisible])
  const { facts, errors: hierarchyErrors, completedReads: hierarchyReads, refresh: refreshHierarchy } = useFocusHierarchy(ordinaryLaneContexts, sourceFacts, config, visible)
  const taskLayout = useAppStore(state => state.focusTaskLayout)
  const list = taskLayout === 'list'
  const boardRowsRef = useRef<HTMLDivElement>(null)
  const [cardViewport] = useState(createFocusCardViewport)
  const [projectOrder, setProjectOrder] = useState<{ by: FocusProjectOrder; revision: number }>({ by: 'activity', revision: 0 })
  const separateRevealRef = useRef<HTMLDivElement>(null)
  const filterContexts = useMemo(() => [...executionRows, ...coordinationContexts], [executionRows, coordinationContexts])
  const scanInteraction = useRef(false)
  const navigationCatalog = useAppStore(workbenchSelectionCatalog)
  const identitySelector = useMemo(createFocusContextIdentitySelector, [])
  const locationsKnown = useAppStore(agentRegionLocationsKnown)
  const lastIdentities = useRef<ReturnType<typeof identitySelector>>(new Map())
  const contextIdentities = useMemo(() => {
    // Only ordinary and coordination Sessions have local Region execution
    // references. Source positions (including aliases) come from their owner.
    if (visible) lastIdentities.current = identitySelector(navigationCatalog, tabs, [...ordinaryRows, ...coordinationContexts], config, layouts, agentRegionExecution, locationsKnown, originalGraph)
    if (!sourceFacts.identities.size) return lastIdentities.current
    const merged = new Map(lastIdentities.current)
    for (const [key, identity] of sourceFacts.identities) {
      const previous = merged.get(key)
      const all = [...(previous?.locations.occurrences ?? []), ...identity.locations.occurrences]
      const unique = [...new Map(all.map(item => [JSON.stringify(item), item])).values()]
      merged.set(key, { ...identity, tabs: previous?.tabs.length ? previous.tabs : identity.tabs, occurrenceCount: unique.length || identity.occurrenceCount,
        locations: { status: unique.length ? 'confirmed' : identity.locations.status, occurrences: unique } })
    }
    return merged
  }, [sourceFacts.identities, visible, identitySelector, navigationCatalog, tabs, ordinaryRows, coordinationContexts, config?.executors, config?.appearance.agentAvatars, config?.workspaces, layouts, locationsKnown, originalGraph])
  const allLanes = useMemo(() => deriveFocusProjectLanes([...ordinaryLaneContexts, ...sourceFacts.contexts], config, facts, contextIdentities, Date.now(), topicSnapshots),
    [ordinaryLaneContexts, sourceFacts.laneRevision, config, facts, topicSnapshots, contextIdentities])
  observedProjectLanes.current = allLanes
  const coordinationLanes = useMemo(() => deriveFocusProjectLanes(coordinationContexts, config, undefined, contextIdentities, Date.now(), topicSnapshots), [coordinationContexts, config, topicSnapshots, contextIdentities])
  const filterLanes = useMemo(() => [...allLanes, ...coordinationLanes], [allLanes, coordinationLanes])
  const collectedZones = useAppStore(state => state.surveyCollectedZones)
  const surveyOrganization = useAppStore(state => state.surveyOrganization)
  const surveyNames = useAppStore(state => state.surveyExplorationNames)
  const surveyLocations = useMemo(() => surveyItemLocations(effectiveSurveyOrganization(surveyOrganization, collectedZones), navigationCatalog),
    [surveyOrganization, collectedZones, navigationCatalog])
  const surveyTabIds = useMemo(() => surveyLocations.flatMap(location => location.tabIds), [surveyLocations])
  const surveyTabs = useAppStore(useShallow(state => Object.fromEntries(surveyTabIds.map(id => [id, state.tabs[id]]))))
  const surveyItems = useMemo(() => readSurveyItems(surveyLocations, surveyTabs, surveyNames), [surveyLocations, surveyTabs, surveyNames])
  const originContent = useAppStore(useShallow(state => ({ bindings: state.spaceZoneBindings, categories: state.topicCategories })))
  const laneMembership = useMemo(() => JSON.stringify(filterLanes.map(lane => [lane.id, lane.hostId, lane.workspaceId, lane.projectId, lane.projectWorkspaceId, lane.topicId, lane.objectKind, lane.contextRefs])), [filterLanes])
  const laneOrigins = useMemo(() => focusLaneOrigins(filterLanes, navigationCatalog, surveyItems, originContent, contextIdentities), [laneMembership, navigationCatalog, surveyItems, originContent, contextIdentities])
  const memberLanes = executionHistory.length ? allLanes : null
  const previousMembers = useRef<ReturnType<typeof focusProjectMembers> | null>(null)
  const membership = useMemo(() => {
    const next = focusProjectMembers(memberLanes ?? [])
    const previous = previousMembers.current
    if (previous && shallow(previous, next)) return previous
    previousMembers.current = next
    return next
  }, [memberLanes])
  const now = Date.now()
  const retained = useMemo(() => retainedFocusProjectVisits(executionHistory, membership, now), [executionHistory, membership])
  const selectVisitTimelines = useMemo(() => {
    let observed: AppState['timelines'] | undefined
    let held: AppState['timelines'] = {}
    return (state: AppState, visible: boolean) => {
      if (!visible) {
        observed = undefined
        return held
      }
      const current = state.timelines
      if (current === observed) return held
      const changed = observed && changedTimelineIds(observed, current)
      observed = current
      let next: AppState['timelines'] = changed ? held : {}
      for (const id of changed ?? retained.hosts.keys()) {
        const hosts = retained.hosts.get(id)
        if (!hosts) continue
        const snapshot = current[id]
        const timeline = snapshot?.agentSessionId === id && (snapshot.sourceHostId === undefined || hosts.has(snapshot.sourceHostId)) ? snapshot : undefined
        if (timeline === next[id]) continue
        if (next === held) next = { ...held }
        if (timeline) next[id] = timeline
        else delete next[id]
      }
      return held = next
    }
  }, [retained])
  const timelines = useAppStore(useShallow(state => selectVisitTimelines(state, addressingVisible)))
  // After a clock rollback, only reaching another recorded visit changes the saved projection.
  const reachedVisit = retained.futureFocusTimes?.find(at => at <= now)
  const retainedProjects = useMemo(() => deriveRetainedFocusProjects(retained, {
    now, timelines, sources: catalogue.sources, sourcesAvailable: catalogue.available
  }), [retained, timelines, catalogue.sources, catalogue.available, reachedVisit])
  const searchingMetadata = taskSearchVisible && Boolean(trimmedQuery)
  const searchCatalog = useMemo(() => searchingMetadata ? focusSearchCatalog(navigationCatalog, agentRegionExecution) : null,
    [searchingMetadata, navigationCatalog, executionRows])
  const searchResult = useMemo(() => searchCatalog
    ? searchFocus(trimmedQuery, { rows: filterContexts, lanes: filterLanes, catalog: searchCatalog, sources: catalogue.sources, history: executionHistory, retained: retainedProjects })
    : null, [trimmedQuery, filterContexts, filterLanes, searchCatalog, catalogue.sources, executionHistory, retainedProjects])
  const searchNames = useMemo(() => {
    if (!searchCatalog || !searchResult) return null
    const names = new Map(filterContexts.map(row => [focusSearchContextKey(row.hostId, row.id, row.kind), row.name]))
    const regions = new Map(searchCatalog.regions.map(region => [JSON.stringify([region.tabId, region.regionId]), region]))
    const catalogTabs = new Map(searchCatalog.tabs.map(tab => [tab.tabId, tab]))
    const zones = new Map(searchCatalog.zones.map(zone => [zone.zoneId, zone]))
    const spaces = new Map(searchCatalog.spaces.map(space => [space.spaceId, space]))
    const spacesByZone = new Map<string, typeof searchCatalog.spaces[number][]>()
    for (const binding of searchCatalog.bindings) {
      const space = spaces.get(binding.spaceId)
      if (!space) continue
      const bound = spacesByZone.get(binding.zoneId) ?? []
      bound.push(space)
      spacesByZone.set(binding.zoneId, bound)
    }
    const descriptions = new Map<string, string>()
    const locationGroups = new Map<string, string | null>()
    const locations = new Map(searchResult.locations.map(location => {
      const ref = location.reference, region = regions.get(JSON.stringify([ref.tabId, ref.regionId]))
      const catalogTab = catalogTabs.get(ref.tabId), zone = catalogTab?.zoneId ? zones.get(catalogTab.zoneId) : undefined
      const hostId = region?.execution?.hostId ?? zone?.hostId
      const workspace = config?.workspaces.find(item => item.id === ref.displayWorkspaceId && item.hostId === hostId)
      const host = config?.hosts.find(item => item.id === hostId), layout = layouts[ref.displayWorkspaceId]
      const index = layout ? groupIds(layout.root).indexOf(ref.groupId) : -1
      const boundSpaces = zone ? spacesByZone.get(zone.zoneId) ?? [] : []
      const namedSpaces = boundSpaces.filter(space => (space.kind === 'mote' || space.kind === 'topic') && space.name.trim())
      const confirmedMoteOrTopic = namedSpaces.length === 1 ? namedSpaces[0]!.name.trim() : undefined
      const placeLabel = confirmedMoteOrTopic && confirmedMoteOrTopic !== workspace?.name
        ? confirmedMoteOrTopic
        : workspace?.name ?? (boundSpaces.length === 1 ? boundSpaces[0]!.name.trim() || 'Original workspace' : 'Original workspace')
      descriptions.set(location.address, `${placeLabel} · ${host?.label ?? hostId ?? 'Host unconfirmed'} · ${index >= 0 ? `Group ${index + 1}` : 'Group unconfirmed'}`)
      locationGroups.set(location.address, hostId && location.kind === 'agent' && location.sessionId ? JSON.stringify([hostId, location.sessionId]) : null)
      const name = hostId && location.sessionId && (location.kind === 'agent' || location.kind === 'terminal')
        ? names.get(focusSearchContextKey(hostId, location.sessionId, location.kind))
        : location.kind === 'file' ? region?.file?.zoneRelativePath || undefined : undefined
      const ids = [ref.regionId, ref.tabId, location.sessionId]
      return [location.address, focusSearchResultName(name, ids) ?? focusSearchResultName(tabs[ref.tabId]?.name, ids)] as const
    }))
    const sources = new Map<string, string>()
    for (const entry of executionHistory) if (entry.identity?.kind === 'agent') {
      const key = JSON.stringify([entry.identity.hostId, entry.sessionId])
      const name = focusSearchResultName(entry.identity.name, [entry.sessionId])
      if (name && !sources.has(key)) sources.set(key, name)
    }
    const unplaced = new Map(searchResult.unplaced.filter(object => object.kind === 'zone').map(object => {
      const zone = zones.get(object.id), workspace = config?.workspaces.find(item => zone && item.id === zone.workspaceId && item.hostId === zone.hostId)
      return [object.id, zone?.branch ?? workspace?.name] as const
    }))
    return { locations, sources, unplaced, descriptions, locationGroups }
  }, [searchResult, filterContexts, searchCatalog, executionHistory, tabs, config?.workspaces, config?.hosts, layouts])

  const lanesByContext = useMemo(() => focusLanesByContext(filterLanes), [filterLanes])
  // The common Region choice is independent of both the project filter and Agent MRU.
  const resourceLaneIds = new Set(currentSurface && currentSurface.kind !== 'agent' && currentSurface.kind !== 'terminal'
    ? filterLanes.filter(lane => lane.workspaceId === currentSurface.workspaceId
      && lane.hostId === config?.workspaces.find(workspace => workspace.id === currentSurface.workspaceId)?.hostId
      && lane.topicId === (tabs[currentReference!.tabId]?.topicId ?? null)).map(lane => lane.id) : [])
  const currentLanes = currentContext ? (lanesByContext.get(focusTopicContextKey(currentContext.hostId, currentContext.id)) ?? []).filter(lane =>
    contextIdentities.get(focusTopicContextKey(currentContext.hostId, currentContext.id))?.locations.status === 'confirmed' &&
    contextIdentities.get(focusTopicContextKey(currentContext.hostId, currentContext.id))!.locations.occurrences.some(occurrence =>
      occurrence.display.workspaceId === lane.workspaceId && occurrence.display.workspaceId === currentReference?.displayWorkspaceId &&
      occurrence.display.groupId === currentReference.groupId && occurrence.display.tabId === currentReference.tabId && occurrence.display.regionId === currentReference.regionId)) : []
  const currentLaneId = currentContext ? currentLanes.length === 1 ? currentLanes[0]!.id : null
    : resourceLaneIds.size === 1 ? resourceLaneIds.values().next().value ?? null : null
  const projectsForRow = useCallback((row: typeof executionRows[number]) =>
    [...new Set((lanesByContext.get(focusTopicContextKey(row.hostId, row.id)) ?? []).map(focusLaneProjectKey))], [lanesByContext])
  const typesForRow = useCallback((row: typeof executionRows[number]): readonly FocusSourceType[] => {
    const key = focusTopicContextKey(row.hostId, row.id)
    const lanes = lanesByContext.get(key) ?? []
    return [...new Set(lanes.flatMap(lane => laneOrigins.get(lane.id)?.contextTypes?.get(key) ?? ['unknown' as const]))]
  }, [lanesByContext, laneOrigins])
  const localHosts = useMemo(() => new Set(config?.hosts.filter(host => host.kind === 'local').map(host => host.id)), [config?.hosts])
  const interactionDuration = filters.interactionMinutes === undefined ? undefined : filters.interactionMinutes * 60_000
  const interactionTimes = interactionDuration === undefined ? undefined : new Map<string, number>()
  let nextInteractionExpiry = Infinity
  const searched = !searchResult && interactionDuration === undefined ? filterContexts : filterContexts.filter(row => {
    const matchesQuery = !searchResult || searchResult.contextKeys.has(focusSearchContextKey(row.hostId, row.id, row.kind))
    if (interactionDuration !== undefined) {
      const interactionAt = focusInteractionTime(row, focusVisits, localHosts, now)
      // Record the time before applying independent search and range restrictions.
      if (interactionAt) interactionTimes!.set(focusTopicContextKey(row.hostId, row.id), interactionAt)
      if (!interactionAt || interactionAt + interactionDuration < now) return false
      if (matchesQuery) nextInteractionExpiry = Math.min(nextInteractionExpiry, interactionAt + interactionDuration + 1)
    }
    return matchesQuery
  })
  useEffect(() => {
    if (!visible || !Number.isFinite(nextInteractionExpiry)) return
    const timer = setTimeout(() => invalidateInteractionClock(clock => clock + 1), Math.max(0, nextInteractionExpiry - Date.now()))
    return () => clearTimeout(timer)
  }, [nextInteractionExpiry, visible])
  const { compareCards, observedGroupChange, unreadGroupChange, acknowledgeGroupChange } = useFocusCardOrder(filterContexts, surfaceVisible, interactionTimes, cardOrderRevision, now)
  const matching = filters.projects.length || filters.types.length ? searched.filter(row =>
    (!filters.projects.length || projectsForRow(row).some(key => focusMatchesProject(key, filters.projects))) &&
    (!filters.types.length || focusMatchesTypes(typesForRow(row), filters.types))) : searched
  const matched = filters.states.length ? matching.filter(row => focusMatchesState(row, filters.states)) : matching
  const revealRow = revealedContext?.lane === 'execution' ? revealedContext.context : null
  const executionIds = new Set(executionRows.map(row => focusTopicContextKey(row.hostId, row.id)))
  const matchedExecution = matched.filter(row => executionIds.has(focusTopicContextKey(row.hostId, row.id)))
  const coordinationResults = filtering ? matched.filter(row => !executionIds.has(focusTopicContextKey(row.hostId, row.id))) : []
  const revealOutsideFilters = Boolean(revealedContext && !matched.includes(revealedContext.context))
  const separateReveal = revealedContext && (revealedContext.lane !== 'execution' || revealOutsideFilters)
  const filtered = revealRow && !separateReveal && !matchedExecution.includes(revealRow) ? [...matchedExecution, revealRow] : matchedExecution
  const selected = sourceSelection?.context ?? (shownSessionId && projection?.selection[0]
    ? focusContextAtRegion(executionRows.filter(row => row.id === shownSessionId), projection.selection[0], agentRegionExecution) ?? undefined : undefined)
  const addressedContext = mapAddress ? executionRows.find(context => collaborationSubjectKey({
    hostId: context.control?.hostId ?? context.hostId, agentSessionId: context.control?.agentSessionId ?? context.id
  }) === mapAddress) : undefined
  const mapContext = revealedContext?.context ?? addressedContext ?? selected
  const selectedCreationKey = mapContext ? focusTopicContextKey(mapContext.hostId, mapContext.id) : undefined
  const showCardRelations = !list || Object.values(groupPinPreferences).some(pins => pins.length > 0)
  const cardRelations = useMemo(() => showCardRelations && selectedCreationKey ? focusSelectedCreations(creation, selectedCreationKey) : undefined,
    [showCardRelations, creation, selectedCreationKey])
  const selectedContextKey = agentReveal && revealedContext ? focusContextIdentityKey(revealedContext.context.hostId, revealedContext.context.id)
    : addressedContext ? focusContextIdentityKey(addressedContext.hostId, addressedContext.id)
    : sourceSelection ? focusContextIdentityKey(sourceSelection.context.hostId, sourceSelection.context.id) : undefined
  const filteredIds = new Set(filtered.map(row => focusTopicContextKey(row.hostId, row.id)))
  const { scope: mapScope, choices: mapChoices } = useMemo(() => {
    const choices: MapSearchOption[] = []
    if (!mapMode || !filtering) return { scope: undefined, choices }
    const scope = new Set<string>()
    for (const context of matchedExecution) {
      const subject = context.control ?? { hostId: context.hostId, agentSessionId: context.id }
      const id = collaborationSubjectKey(subject)
      if (trimmedQuery && !scope.has(id)) choices.push({ id, name: context.name, detail: subject.hostId + ' · ' + subject.agentSessionId })
      scope.add(id)
    }
    return { scope, choices }
  }, [mapMode, filtering, trimmedQuery, matchedExecution])
  const selectMapWorkface = useCallback((context: FocusContext, reference: WorkbenchProjectionSelection) => {
    const applied = onSelectContext ? onSelectContext(context.id, reference) : storedFocusExecutionSession(context.id, reference)
    if (applied !== false) {
      dismissProjectLauncher()
      setSourceChoices(null)
      clearReveal()
    }
    return applied
  }, [onSelectContext, storedFocusExecutionSession, dismissProjectLauncher, clearReveal])
  const openMapWorkface = useCallback((context: FocusContext, reference: WorkbenchProjectionSelection) => {
    if (selectMapWorkface(context, reference) !== false) {
      setMapAddress(null)
      useAppStore.getState().setFocusView('list')
    }
  }, [selectMapWorkface])
  const collectedLanes = useFocusCollectionLanes(allLanes, navigationCatalog, originContent, boardRowsRef, scanInteraction, taskScanVisible)
  const originalPins = groupPinPreferences[FOCUS_AGENT_PIN_SCOPE] ?? EMPTY_FOCUS_AGENT_PINS
  const previousPinGroups = useRef<ReadonlyMap<string, FocusAgentPinGroup>>(new Map())
  const pinGroups = useMemo(() => {
    const inherited = originalFocusPinGroups(originalPins, executionRows, collectedLanes, sourceFacts.runtimeByHost)
    const next = new Map<string, FocusAgentPinGroup>()
    for (const lane of collectedLanes) {
      const group = focusScanPreferenceKey(lane)
      if (!group) continue
      const scope = focusAgentPinScope(group)
      const pins = inherited.get(scope) ?? EMPTY_FOCUS_AGENT_PINS
      const previous = previousPinGroups.current.get(scope)
      next.set(scope, previous && previous.runtimeByHost === sourceFacts.runtimeByHost && shallow(previous.originalPins, pins) ? previous : { scope, originalPins: pins, runtimeByHost: sourceFacts.runtimeByHost })
    }
    previousPinGroups.current = next
    return next
  }, [originalPins, executionRows, collectedLanes, sourceFacts.runtimeByHost])
  const orderedLanes = useFocusProjectOrder(collectedLanes, taskScanVisible, boardRowsRef, scanInteraction, config?.focus?.projects, projectOrder.by, projectOrder.revision)
  const boardLanes = filterFocusScanLanes(orderedLanes,
    lane => filters.projects.length === 0 || focusMatchesProject(focusLaneProjectKey(lane), filters.projects), filteredIds)
  const scansByContext = new Map<string, { scanId: string; originalId: string }[]>()
  for (const lane of boardLanes) for (const original of lane.collection?.topics ?? [lane]) for (const ref of original.contextRefs) {
    const key = focusTopicContextKey(ref.hostId, ref.id), entries = scansByContext.get(key) ?? []
    entries.push({ scanId: lane.id, originalId: original.id }); scansByContext.set(key, entries)
  }
  const displayedCurrentLaneId = currentLaneId
  const rowsByLane = new Map<string, typeof filtered>()
  for (const row of filtered) {
    for (const scanId of new Set((scansByContext.get(focusTopicContextKey(row.hostId, row.id)) ?? []).map(scan => scan.scanId))) {
    const rows = rowsByLane.get(scanId) ?? []
    rows.push(row)
    rowsByLane.set(scanId, rows)
    }
  }
  const quietLanes = new Set(boardLanes.filter(lane => !lane.locationUnconfirmed && !lane.recovery
    && focusQuietProject(rowsByLane.get(lane.id) ?? [], focusVisits, Date.now())).map(lane => lane.id))
  const protectedLanes = new Set(boardLanes.filter(lane => (rowsByLane.get(lane.id) ?? []).some(row =>
    row.bucket === 'attention' || row.bucket === 'working' || row.activitySemantic !== 'idle' || row.runUnobserved || row.detailKind === 'service')).map(lane => lane.id))
  const revealedLaneIds = new Set(agentReveal && revealedContext ? (scansByContext.get(focusTopicContextKey(revealedContext.context.hostId, revealedContext.context.id)) ?? []).map(item => item.scanId) : [])
  const filteredRetainedProjects = retainedProjects.filter(item => interactionDuration === undefined && focusMatchesProject(item.key, filters.projects) && filters.states.length === 0 && focusMatchesTypes(['unknown'], filters.types)
    && (!searchResult || searchResult.projectKeys.has(item.key)))
  const currentProjectKeys = new Set(boardLanes.map(focusScanProjectKey))
  const boardHistory = filteredRetainedProjects.filter(item => isRecentFocusProject(item, now) || currentProjectKeys.has(item.key))
  const pastProjects = filteredRetainedProjects.filter(item => !isRecentFocusProject(item, now) && !currentProjectKeys.has(item.key))
  const readProjectHistory = useCallback((at: number) => {
    if (at > 0) setHistoryWindowRequest(current => ({ at, sequence: (current?.sequence ?? 0) + 1 }))
  }, [])
  const [laneMetrics, setLaneMetrics] = useState<FocusLaneMetrics & { measured: boolean }>({ width: 0, padding: 4, gap: 2, cardGap: 2, measured: false })
  const [documentActive, setDocumentActive] = useState(document.visibilityState !== 'hidden')
  useEffect(() => {
    const observe = () => setDocumentActive(document.visibilityState !== 'hidden')
    observe(); document.addEventListener('visibilitychange', observe)
    return () => document.removeEventListener('visibilitychange', observe)
  }, [])
  const sourceStatus = useMemo(() => <FocusSourceStatus catalogue={catalogue} laneErrors={hierarchyErrors}
    laneReads={hierarchyReads} onRetryLanes={refreshHierarchy} visible={visible && documentActive} locationIssues={sourceFacts.issues} />,
  [catalogue, hierarchyErrors, hierarchyReads, refreshHierarchy, visible, documentActive, sourceFacts.issues])
  const activitySubjects = useMemo(() => new Set([...filterContexts, ...(revealedContext ? [revealedContext.context] : [])]
    .filter(context => context.kind === 'agent').map(focusListActivityKey)), [filterContexts, revealedContext])
  const [listActivity] = useState(createFocusListActivity)
  const hasBoardLanes = boardLanes.length > 0 || boardHistory.length > 0
  const hasBoardCards = hasBoardLanes || pastProjects.length > 0
  const waitForLaneGrid = useRef<(() => void) | null>(null)
  const onLaneGridMounted = useCallback(() => waitForLaneGrid.current?.(), [])
  useLayoutEffect(() => {
    const rows = boardRowsRef.current ?? focusLayoutRef.current?.querySelector<HTMLElement>('.focus-retained-projects__rows')
    if (!visible || !documentActive || !hasBoardCards || !rows || typeof ResizeObserver === 'undefined') return
    let active = true
    const measure: ResizeObserverCallback = entries => {
      if (!active || document.visibilityState === 'hidden') return
      // Rows stretch each lane's grid across this content box. Its RO width
      // already excludes the scroll bar and preserves fractional CSS pixels.
      // One visible initial read establishes actual columns before paint;
      // subsequent deliveries use the observer's content box directly.
      const width = entries.find(entry => entry.target === rows)?.contentRect.width ?? rows.clientWidth
      if (width <= 0) { setLaneMetrics(current => current.measured ? current : { ...current, measured: true }); return }
      const group = rows.querySelector<HTMLElement>('.focus-project-lanes__groups, .focus-agent-pins')
      if (!group) return
      const style = getComputedStyle(group)
      const gap = parseFloat(getComputedStyle(rows).getPropertyValue('--focus-card-gap')) || parseFloat(style.columnGap) || 0
      const next = { width, padding: (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0), gap, cardGap: gap, measured: true }
      setLaneMetrics(current => current.measured && current.width === next.width && current.padding === next.padding && current.gap === next.gap && current.cardGap === next.cardGap ? current : next)
    }
    let observer: ResizeObserver | undefined
    const start = () => {
      if (!rows.querySelector('.focus-project-lanes__groups, .focus-agent-pins')) return
      waitForLaneGrid.current = null
      observer = new ResizeObserver(measure)
      observer.observe(rows)
      measure([], observer)
    }
    // A restored project header or a pin-only lane may precede the first grid.
    waitForLaneGrid.current = start
    start()
    return () => { active = false; waitForLaneGrid.current = null; observer?.disconnect() }
  }, [visible, documentActive, hasBoardCards, hasBoardLanes, list])
  const projectOptions = useMemo(() => {
    const options = [...new Map([...filterLanes.map(lane => ({ id: focusLaneProjectKey(lane), name: lane.labels[0]!, hostId: lane.hostId })),
      ...retainedProjects.map(item => ({ id: item.key, name: item.name, hostId: item.hostId }))].map(item => [item.id, item])).values()]
    const names = new Map<string, number>(), hosts = new Map(config?.hosts.map(host => [host.id, host.label]))
    for (const item of options) names.set(item.name, (names.get(item.name) ?? 0) + 1)
    return options.map(item => ({ ...item, name: names.get(item.name)! > 1 ? `${item.name} · ${hosts.get(item.hostId) || item.hostId}` : item.name, count: 0 }))
  }, [filterLanes, retainedProjects, config?.hosts])
  const filterOptions = useMemo(() => {
    const states = new Map<FocusStateFilter, number>(), types = new Map<FocusSourceType, number>()
    if (!visible || !inspectingFilters) return { projects: projectOptions, states, types }

    // Each open-menu facet excludes only its own dimension.
    const projectCounts = new Map<string, number>()
    for (const row of searched) {
      const keys = projectsForRow(row), sourceTypes = typesForRow(row)
      const projectMatch = !filters.projects.length || keys.some(key => focusMatchesProject(key, filters.projects))
      const typeMatch = focusMatchesTypes(sourceTypes, filters.types), stateMatch = focusMatchesState(row, filters.states)
      if (typeMatch && stateMatch) for (const key of keys) projectCounts.set(key, (projectCounts.get(key) ?? 0) + 1)
      if (projectMatch && typeMatch) for (const state of FOCUS_FILTER_STATES) if (focusMatchesState(row, [state.id])) states.set(state.id, (states.get(state.id) ?? 0) + 1)
      if (projectMatch && stateMatch) for (const type of sourceTypes) types.set(type, (types.get(type) ?? 0) + 1)
    }
    return { projects: projectOptions.map(option => ({ ...option, count: projectCounts.get(option.id) ?? 0 })), states, types }
  }, [visible, inspectingFilters, projectOptions, searched, projectsForRow, typesForRow, filters])
  const [moteChoices, setMoteChoices] = useState<{ id: string; references: WorkbenchProjectionSelection[] } | null>(null)
  const moteChoicesRef = useRef<HTMLDivElement>(null)
  const choiceFocusOrigin = useRef<Element | null>(null)
  const restoreChoiceFocus = useRef(false)
  const dismissMoteChoices = () => {
    restoreChoiceFocus.current = Boolean(moteChoicesRef.current?.contains(document.activeElement))
    setMoteChoices(null)
  }
  useLayoutEffect(() => {
    if (!moteChoices) {
      if (!restoreChoiceFocus.current) return
      restoreChoiceFocus.current = false
      if (document.activeElement !== document.body && document.activeElement?.isConnected) return
      const origin = choiceFocusOrigin.current
      if (origin instanceof HTMLElement && origin !== document.body && origin.isConnected && origin.getClientRects().length && !origin.closest('[hidden], [inert]')) origin.focus({ preventScroll: true })
      else searchRef.current?.focus({ preventScroll: true })
      return
    }
    moteChoicesRef.current?.scrollIntoView({ block: 'nearest' })
    if (document.activeElement === choiceFocusOrigin.current) moteChoicesRef.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
  }, [moteChoices])
  useEffect(() => { setMoteChoices(null) }, [query, filters, visible])
  const openMoteContext = (id: string, exactReference?: WorkbenchProjectionSelection) => {
    dismissProjectLauncher()
    const current = useAppStore.getState()
    const session = sessionPresentationById(current.sessions).get(id)
    const topicSnapshots = scratchTopicsForConfig(current.config, current.scratchTopicSnapshots)
    const { workspace, topicId } = session ? workspaceTopicForSession(current.config, session, topicSnapshots) : { workspace: undefined, topicId: null }
    if (!topicId || focusLaneForSession(topicId, scratchTopicsForWorkspace(current.scratchTopicSnapshots, workspace)) !== 'pmo') {
      current.reportError(new Error('This context is no longer confirmed as Mote. The original work and locations remain available.'))
      return
    }
    const locations = [...new Map(workbenchSelectionCatalog(current).locations.filter(location => {
      const tab = current.tabs[location.tabId], surface = tab?.regions[location.regionId]
      return tab?.topicId === topicId && surface?.kind === 'agent' && surface.sessionId === id
    }).map(location => [JSON.stringify([location.displayWorkspaceId, location.groupId, location.tabId, location.regionId]), location])).values()]
    const held = readPmoTeamsTopicFloatingState()?.reference
    if (exactReference && !locations.some(location => sameWorkbenchProjectionSelection(location, exactReference))) {
      current.reportError(new Error('The selected original Mote location is no longer confirmed. The original work is kept.'), { kind: 'indeterminate' })
      return
    }
    const reference = exactReference ?? (held && locations.some(location => sameWorkbenchProjectionSelection(location, held))
      ? held : locations.length === 1 ? locations[0] : undefined)
    if (!reference) {
      choiceFocusOrigin.current = document.activeElement
      setMoteChoices({ id, references: locations })
      return
    }
    const tab = current.tabs[reference.tabId]!
    setMoteChoices(null)
    focusPmoSession(id)
    requestPmoTeamsTopicFloatingOpen({ targetTopicId: topicId, ...(tab ? { targetTabId: tab.id } : {}), ...(reference ? { reference } : {}), onReturnFocus: () => {
      if (useAppStore.getState().mainSurface === 'agents') searchRef.current?.focus({ preventScroll: true })
    } })
  }
  const compareSearchCards = useCallback((a: FocusContext, b: FocusContext, changes?: FocusGroupChanges) => {
    if (searchResult) {
      const tierA = searchResult.sessionMatches[focusSearchContextKey(a.hostId, a.id, a.kind)]?.tier ?? 5
      const tierB = searchResult.sessionMatches[focusSearchContextKey(b.hostId, b.id, b.kind)]?.tier ?? 5
      if (tierA !== tierB) return tierA - tierB
    }
    return compareCards(a, b, changes)
  }, [searchResult, compareCards])
  const sortedCoordination = useMemo(() => [...coordinationResults].sort((a, b) => {
    if (searchResult) {
      const tierA = searchResult.sessionMatches[focusSearchContextKey(a.hostId, a.id, a.kind)]?.tier ?? 5
      const tierB = searchResult.sessionMatches[focusSearchContextKey(b.hostId, b.id, b.kind)]?.tier ?? 5
      if (tierA !== tierB) return tierA - tierB
    }
    const bucketDiff = COORDINATION_BUCKET_RANK[a.bucket] - COORDINATION_BUCKET_RANK[b.bucket]
    return bucketDiff !== 0 ? bucketDiff : compareCards(a, b)
  }), [coordinationResults, searchResult, compareCards])
  const moteCardTopics = useMemo(() => {
    const topics = new Map<string, FocusTopicHeading>()
    if (!sortedCoordination.length) return topics
    for (const context of sortedCoordination) {
      if (!context.topicId) continue
      const directWorkspace = config?.workspaces.find(w => w.id === context.workspaceId && w.hostId === context.hostId)
      let resolvedWorkspace = directWorkspace
      let resolvedTopic = directWorkspace
        ? scratchTopicsForWorkspace(topicSnapshots, directWorkspace)?.find(t => t.id === context.topicId && !t.readError)
        : undefined
      type ResolvedTopic = NonNullable<typeof resolvedTopic>
      if (!resolvedTopic) {
        const matches: { workspace: NonNullable<typeof directWorkspace>; topic: ResolvedTopic }[] = []
        for (const workspace of config?.workspaces ?? []) {
          if (workspace.hostId !== context.hostId) continue
          const found = scratchTopicsForWorkspace(topicSnapshots, workspace)?.find(t => t.id === context.topicId && !t.readError && t.kind === 'mote')
          if (found) matches.push({ workspace, topic: found })
        }
        if (matches.length === 1) {
          resolvedWorkspace = matches[0]!.workspace
          resolvedTopic = matches[0]!.topic
        }
      }
      const moteName = resolvedTopic?.title?.trim()
      if (!resolvedWorkspace || !resolvedTopic || !moteName) continue
      const target = topicSpaceIconTarget(resolvedWorkspace, resolvedTopic)
      const key = target?.key
      topics.set(focusTopicContextKey(context.hostId, context.id), {
        id: resolvedTopic.id,
        name: moteName,
        summary: resolvedTopic.summary || null,
        tagContent: <span className="focus-context__topic focus-context__topic--mote" data-focus-mote-id={resolvedTopic.id} title={`Mote · ${moteName}`}>
          <SpaceObjectIcon kind="mote" name={moteName} manualIcon={key ? spaceObjectIcons[key] ?? null : null}
            avatarWorkspaceId={target?.avatarTarget?.workspaceId} avatarTopicId={target?.avatarTarget?.topicId} avatarObjectKey={key} />
          <span>{moteName}</span>
        </span>
      })
    }
    return topics
  }, [sortedCoordination, config, topicSnapshots, spaceObjectIcons])
  const moteExplicitType = filters.types.includes('mote')
  const moteCapped = !moteExplicitType && hasBoardLanes && sortedCoordination.length > MOTE_COORDINATION_DEFAULT_LIMIT
  const visibleCoordination = moteCapped && !moteExpanded ? sortedCoordination.slice(0, MOTE_COORDINATION_DEFAULT_LIMIT) : sortedCoordination
  const hiddenCoordinationCount = sortedCoordination.length - visibleCoordination.length
  const contextsMatchCount = mapMode ? mapChoices.length : filtered.length + filteredRetainedProjects.length + sortedCoordination.length
  const locationsMatchCount = (searchResult?.locations.length ?? 0) + (searchResult?.unplaced.length ?? 0)
  const historySourcesCount = searchResult?.sources.length ?? 0
  hasHistorySources.current = historySourcesCount > 0
  const historySegmentCount = historySourcesCount + (historyOpen ? historySearch.result!.hits.length : 0)
  const defaultSearchSegment: FocusSearchSegment = contextsMatchCount > 0
    ? 'contexts'
    : locationsMatchCount > 0
      ? 'locations'
      : historySegmentCount > 0
        ? 'history'
        : 'contexts'
  const activeSearchSegment: FocusSearchSegment = !trimmedQuery
    ? 'contexts'
    : manualSegment ?? (historyOpen ? 'history' : defaultSearchSegment)
  const showingContexts = activeSearchSegment === 'contexts'
  const boardActive = taskScanVisible && showingContexts && documentActive
  const [activeSearchIndex, setActiveSearchIndex] = useState<number | null>(null)
  useEffect(() => { setActiveSearchIndex(null) }, [trimmedQuery, activeSearchSegment, workfaceScan, historyOpen, mapMode])
  const navigableSearchItems = useMemo(() => {
    if (workfaceScan || !trimmedQuery || historyOpen) return [] as (
      | FocusSearchTaskItem
      | { kind: 'location'; location: import('../lib/focus-search').FocusSearchLocation }
      | { kind: 'source'; key: string; source: import('@agentmux/core').AgentSessionHistoryDescriptor }
    )[]
    if (activeSearchSegment === 'contexts') {
      if (mapMode) return [] // The map input navigates its own visible options.
      const items: FocusSearchTaskItem[] = []
      const seen = new Set<string>()
      if (!moteCollapsed) {
        for (const context of visibleCoordination) {
          const key = focusTopicContextKey(context.hostId, context.id)
          if (seen.has(key)) continue
          seen.add(key); items.push({ kind: 'mote', key, id: context.id })
        }
      }
      for (const lane of boardLanes) {
        const laneContexts = lane.zones
          ? [...new Map(lane.zones.flatMap(zone => rowsByLane.get(zone.id) ?? []).map(context => [focusTopicContextKey(context.hostId, context.id), context])).values()]
          : rowsByLane.get(lane.id) ?? []
        for (const context of [...laneContexts].sort(compareSearchCards)) {
          const key = focusTopicContextKey(context.hostId, context.id)
          if (seen.has(key)) continue
          seen.add(key); items.push({ kind: 'execution', key, context, scanId: lane.id })
        }
      }
      return items
    }
    if (activeSearchSegment === 'locations' && searchResult) {
      return groupFocusSearchLocations(searchResult.locations, location => searchNames?.locationGroups.get(location.address) ?? null)
        .flatMap(group => group.items)
        .map(location => ({ kind: 'location' as const, location }))
    }
    if (activeSearchSegment === 'history' && searchResult) {
      return searchResult.sources.filter(source => source.state !== 'deleted').map(source => ({ kind: 'source' as const, key: JSON.stringify([source.hostId, source.agentSessionId]), source }))
    }
    return []
  }, [workfaceScan, trimmedQuery, historyOpen, activeSearchSegment, mapMode, moteCollapsed, visibleCoordination, boardLanes, rowsByLane, compareSearchCards, searchResult, searchNames])
  const boundedSearchIndex = activeSearchIndex !== null && activeSearchIndex < navigableSearchItems.length ? activeSearchIndex : null
  const activeSearchItem = boundedSearchIndex !== null ? navigableSearchItems[boundedSearchIndex] ?? null : null
  const activeSearchOptionId = activeSearchItem
    ? activeSearchItem.kind === 'location'
      ? `focus-search-opt-loc-${boundedSearchIndex}`
      : activeSearchItem.kind === 'source'
        ? `focus-search-opt-src-${boundedSearchIndex}`
        : `focus-search-opt-ctx-${boundedSearchIndex}`
    : undefined
  const activeContextKey = activeSearchItem && (activeSearchItem.kind === 'mote' || activeSearchItem.kind === 'execution') ? activeSearchItem.key : null
  const activeLocationAddress = activeSearchItem?.kind === 'location' ? activeSearchItem.location.address : null
  const activeSourceKey = activeSearchItem?.kind === 'source' ? activeSearchItem.key : null
  useEffect(() => {
    if (boundedSearchIndex === null) return
    const target = focusLayoutRef.current?.querySelector<HTMLElement>('[data-search-active="true"]')
    target?.scrollIntoView?.({ block: 'nearest' })
  }, [boundedSearchIndex, activeSearchSegment])
  const projectNameById = useMemo(() => new Map(projectOptions.map(option => [option.id, option.name])), [projectOptions])
  const selectSearchLocation = (location: import('../lib/focus-search').FocusSearchLocation) => {
    if (onSelectLocation) {
      const opened = onSelectLocation(location.reference)
      if (mapMode && opened !== false) useAppStore.getState().setFocusView('list')
      return opened
    }
    if (location.sessionId) return focusExecutionSession(location.sessionId, location.reference)
    useAppStore.getState().reportError(new Error('The original location is kept. Its navigation is not confirmed in this view.'))
  }
  const activateSearchItem = (item: NonNullable<typeof activeSearchItem>) => {
    if (item.kind === 'location') { selectSearchLocation(item.location); return }
    if (item.kind === 'source') { setManualSegment('history'); historySearch.start(item.source, searchNames?.sources.get(item.key)); return }
    if (item.kind === 'mote') openMoteContext(item.id)
    else selectTimelineContext(item.context)
  }
  const locateMapChoice = (agentId: string) => {
    setMapAddress(agentId)
    setMapLocate({ agentId, token: {} })
  }
  // An Agent can belong to several scan groups. A search option or reveal has one presented occurrence.
  const revealScanId = agentReveal && revealedContext && !separateReveal
    ? scansByContext.get(focusTopicContextKey(revealedContext.context.hostId, revealedContext.context.id))?.[0]?.scanId : undefined
  const [deriveSelection, setDeriveSelection] = useState<ReadonlyMap<string, AgentMuxFocusContextReference>>(() => new Map())
  const toggleDeriveSelection = useCallback((context: FocusContext) => setDeriveSelection(selection => {
    const key = focusContextIdentityKey(context.hostId, context.id)
    const next = new Map(selection)
    if (next.has(key)) next.delete(key)
    else next.set(key, { hostId: context.hostId, contextId: context.id })
    return next
  }), [])
  const laneRows = (lane: typeof boardLanes[number], heading: ReactNode, compact = false) => {
    const contexts = lane.zones ? [...new Map(lane.zones.flatMap(zone => rowsByLane.get(zone.id) ?? []).map(context => [focusTopicContextKey(context.hostId, context.id), context])).values()] : rowsByLane.get(lane.id) ?? []
    const groupKey = focusScanPreferenceKey(lane)
    const scope = groupKey ? focusAgentPinScope(groupKey) : undefined
    const pinGroup = scope ? pinGroups.get(scope) : undefined
    const saved = scope ? groupPinPreferences[scope] ?? EMPTY_FOCUS_AGENT_PINS : EMPTY_FOCUS_AGENT_PINS
    const savedPins = pinGroup && (saved.length || pinGroup.originalPins.length) ? resolveFocusAgentPins(saved, pinGroup.originalPins) : []
    const { entries, ordinary } = focusLanePinEntries(savedPins, contexts, pinGroup?.runtimeByHost)
    const includesScan = (id: string) => lane.id === id || lane.zones?.some(zone => zone.id === id)
    const searchKey = activeSearchItem?.kind === 'execution' && includesScan(activeSearchItem.scanId) ? activeSearchItem.key : undefined
    const revealHere = !agentReveal || (revealScanId !== undefined && includesScan(revealScanId))
    const selectedKey = revealHere ? selectedContextKey : undefined
    const selectedId = revealHere ? shownSessionId : null
    const revealRequest = revealHere ? agentReveal : null
    const sharedCards = {
      viewport: cardViewport, scrollRef: boardRowsRef, visible: !compact && boardActive,
      identities: contextIdentities, goalLinks, interactionTimes, visits: focusVisits,
      selectedKey, selectedId, activeSearchKey: searchKey, activeSearchId: activeSearchOptionId,
      creation, creationRelatedKeys: cardRelations?.relatedKeys, revealRequest, onRevealed: finishReveal,
      replyLines, pinGroup, onSelect: selectCardExecutionSession, deriveSelection, onToggleDerive: toggleDeriveSelection
    }
    const alignCards = entries.some(entry => entry.mode === 'pinned-only')
    const pinCardWidth = alignCards && laneMetrics.width > 0 ? focusCardColumnWidth(laneMetrics) : undefined
    return <FocusScanLaneContent list={list} alignCards={alignCards} lane={lane} compact={compact}
    contexts={contexts} ordinary={ordinary} compareCards={compareSearchCards} observedGroupChange={observedGroupChange}
    heading={heading} metrics={laneMetrics} onGridMounted={onLaneGridMounted} replyLines={replyLines} topicPresentation={topicPresentation}
    pins={pinGroup && entries.length ? topics => <FocusPinnedAgents group={pinGroup} name={lane.collection ? lane.name : lane.labels[0] ?? lane.name}
      entries={entries} onOpen={openPinnedAgent} searchRef={searchRef} cards={{ ...sharedCards, topics }} cardWidth={pinCardWidth} /> : undefined}
    creation={creation} visibleKeys={filteredIds} revealKey={agentReveal?.pending ? selectedCreationKey : undefined}
    renderCards={(grouped, _columns, changes, topics, sections, creationRows, toggleCreation) => <FocusContextCards {...sharedCards}
      list={list} contexts={grouped} layoutReady={list || laneMetrics.measured} topics={topics} sections={sections}
      groupChanges={{
        forCard: context => unreadGroupChange(changes.get(focusTopicContextKey(context.hostId, context.id))),
        acknowledge: acknowledgeGroupChange
      }}
      creationRows={creationRows} onToggleCreation={toggleCreation} onOpenRelated={selectTimelineContext} />} />
  }
  const leadingResults = sortedCoordination.length || moteChoices ? <>
      {sortedCoordination.length ? <section className="focus-coordination-results" aria-label="Matching Mote coordination contexts" data-collapsed={moteCollapsed || undefined}>
        <header>
          <button type="button" className="focus-coordination-results__toggle" aria-expanded={!moteCollapsed} title="Independent coordination focus" onClick={() => setMoteCollapsed(value => !value)}>
            <DisclosureIcon size={12} aria-hidden="true" />
            <ThemeObjectTeamIcon size={13} aria-hidden="true" />
            <strong>Mote coordination</strong>
            <span className="focus-coordination-results__count">{moteCapped && !moteExpanded ? `${visibleCoordination.length} / ${sortedCoordination.length}` : sortedCoordination.length}</span>
          </button>
          {!moteCollapsed && moteCapped && moteExpanded ? <button type="button" className="focus-coordination-results__more" onClick={() => setMoteExpanded(false)}>Show fewer</button> : null}
        </header>
        {!moteCollapsed ? <WorkbenchPresentationContext.Provider value={cardPresentation}><div className="focus-coordination-results__body">
          <FocusContextCards list={list} replyLines={replyLines} contexts={visibleCoordination} topics={moteCardTopics} interactionTimes={interactionTimes} viewport={cardViewport} scrollRef={boardRowsRef} visible={boardActive}
            selectedId={selectedMoteId} activeSearchKey={activeContextKey} activeSearchId={activeSearchOptionId} goalLinks={goalLinks} identities={contextIdentities} onSelect={id => openMoteContext(id)} />
          {hiddenCoordinationCount > 0 ? <div className="focus-coordination-results__footer">
            <button type="button" className="focus-coordination-results__more" data-focus-mote-expand="" onClick={() => setMoteExpanded(true)}>
              Expand remaining {hiddenCoordinationCount}
            </button>
          </div> : moteCapped && moteExpanded ? <div className="focus-coordination-results__footer">
            <button type="button" className="focus-coordination-results__more" onClick={() => setMoteExpanded(false)}>Show fewer</button>
          </div> : null}
        </div></WorkbenchPresentationContext.Provider> : null}
      </section> : null}
      {moteChoices ? <div ref={moteChoicesRef} className="focus-location-choices" role="group" aria-label="Choose original Mote location">
        <p>{moteChoices.references.length ? 'Choose the exact original Mote location.' : 'No original Mote location is confirmed. The context and current work are kept.'}</p>
        {moteChoices.references.map(reference => {
          const layout = layouts[reference.displayWorkspaceId]
          return <FocusLocationChoice key={JSON.stringify(reference)} reference={reference}
            workspaceName={config?.workspaces.find(workspace => workspace.id === reference.displayWorkspaceId)?.name ?? reference.displayWorkspaceId}
            groupIndex={layout ? groupIds(layout.root).indexOf(reference.groupId) : -1}
            onSelect={() => openMoteContext(moteChoices.id, reference)} />
        })}
        <Button type="button" onClick={dismissMoteChoices}>Dismiss location choices</Button>
      </div> : null}
  </> : undefined
  return <SpaceSourceReaders><FocusListActivityContext.Provider value={listActivity}>
    <FocusListActivitySource activity={listActivity} subjects={activitySubjects} enabled={visible && documentActive} />
    <section className={`global-board-surface global-focus-surface ${showWorkspace && !mapExpanded ? 'global-board-surface--session-open' : ''}`} aria-label="Focus" data-desktop-focus-view={mapMode ? undefined : 'list'} data-task-layout={taskLayout} data-focus-reply-lines={replyLines} data-focus-topic-presentation={topicPresentation} hidden={!surfaceVisible} inert={!addressingVisible} aria-hidden={!surfaceVisible} style={{ ...focusSelectionStyle(config?.focus), display: surfaceVisible ? undefined : 'none', '--focus-workspace-width': `calc(${workspaceRatio * 100}% - 6px)`, '--focus-reply-lines': replyLines, '--focus-card-track-height': `${focusCardTrackHeight(replyLines)}px` } as CSSProperties}>
    <FocusToolbar actions={<div className="focus-map-tools" hidden={!mapMode}>
      <div ref={setMapTools} hidden={!showingContexts} />
      {showWorkspace && onMapExpandedChange ? <IconButton type="button"
        aria-label={mapExpanded ? 'Restore Focus workspace' : 'Expand map'}
        title={mapExpanded ? 'Restore Focus workspace' : 'Expand map'}
        onClick={() => onMapExpandedChange(!mapExpanded)}>
        {mapExpanded ? <RestoreWorkspaceIcon size={15} /> : <ExpandMapIcon size={15} />}
      </IconButton> : null}
    </div>} layoutRows={boardRowsRef} onOpenCollaboration={!mapMode && !projectLauncher && !sourceSelection && mapContext?.kind === 'agent' ? () => useAppStore.getState().openCollaborationMap({ kind: 'focus', subject: { hostId: mapContext.control?.hostId ?? mapContext.hostId, agentSessionId: mapContext.control?.agentSessionId ?? mapContext.id }, name: mapContext.name }) : undefined} active={addressingVisible} selectedId={mapMode || projectLauncher ? null : sourceSelection?.context.id ?? shownSessionId} selected={mapMode ? undefined : selected} tabId={mapMode || projectLauncher || sourceSelection ? null : selectedTab?.id ?? null} reference={!projectLauncher && projection?.selection.length === 1 ? projection.selection[0] : undefined} onReview={() => setRequestId(shownSessionId)} onCloseWorkspace={closeWorkspace} regionOnly={regionOnly} onToggleRegion={!projectLauncher && (projection || sourceSelection) ? onToggleRegion : undefined}>
      <div className="focus-filters">
        <div className="global-board-toolbar__controls">
          {onOpenWorkface && !mapMode ? <button type="button" className="focus-workface-control" aria-pressed={workfaceScan}
            aria-label={workfaceScan ? 'Show Focus tasks' : 'Browse project workfaces'}
            title={workfaceScan ? 'Show Focus tasks' : 'Browse project workfaces'} onClick={() => setWorkfaceScan(value => !value)}>
            {workfaceScan ? <TaskScanIcon size={14} /> : <WorkfacesIcon size={14} />}<span>{workfaceScan ? 'Tasks' : 'Tabs'}</span>
          </button> : null}
          {workfaceScan ? <FocusWorkfaceControls value={workfaceFilter} onChange={changeWorkfaceFilter} searchRef={workfaceSearchRef} /> : <>
          <FocusFilters value={filters} onChange={changeFilters} onInspectChange={setInspectingFilters} visible={taskSearchVisible} onClear={clearLocalFilters} onHistory={() => startHistorySearch()} historyAvailable={Boolean(trimmedQuery)}
            search={<>
              <label className="global-board-search"><ThemeActionSearchIcon size={13} /><CollaborationMapSearchInput
                inputRef={searchRef} choices={mapMode && taskSearchVisible && showingContexts && !historyOpen ? mapChoices : undefined}
                onLocate={locateMapChoice} aria-label="Search contexts" aria-activedescendant={activeSearchOptionId} placeholder="Find agents, IDs or links" title="Filter names, activity, paths and original object IDs or links. Use ↑/↓ and Enter to open a match, or ⌘Enter to search conversation history." onKeyDown={event => {
                if (event.key === 'ArrowDown' && trimmedQuery && !historyOpen && navigableSearchItems.length > 0) {
                  event.preventDefault()
                  setActiveSearchIndex(current => current === null ? 0 : (current + 1) % navigableSearchItems.length)
                  return
                }
                if (event.key === 'ArrowUp' && trimmedQuery && !historyOpen && navigableSearchItems.length > 0) {
                  event.preventDefault()
                  setActiveSearchIndex(current => current === null ? navigableSearchItems.length - 1 : (current - 1 + navigableSearchItems.length) % navigableSearchItems.length)
                  return
                }
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (event.metaKey || event.ctrlKey) { startHistorySearch(); return }
                  if (activeSearchItem) { activateSearchItem(activeSearchItem); return }
                  if (mapMode && navigableSearchItems.length === 1) { activateSearchItem(navigableSearchItems[0]!); return }
                  startHistorySearch()
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault(); event.stopPropagation()
                  if (historyOpen) closeHistorySearch()
                  else if (query) setQuery('')
                  else searchRef.current?.blur()
                }
              }} value={query} onChange={(event) => setQuery(event.target.value)} />{query ? <button type="button" className="focus-search-clear" aria-label="Clear search" title="Clear search · Esc" onClick={event => { event.preventDefault(); event.stopPropagation(); setQuery(''); searchRef.current?.focus({ preventScroll: true }) }}><ClearSearchIcon size={12} aria-hidden="true" /></button> : null}</label>
              {trimmedQuery ? <button type="button" className="focus-search-history-trigger" aria-label="Search retained conversation text" title="Search conversations · ⌘↵" onClick={event => startHistorySearch(event.currentTarget)}><ConversationSearchIcon size={13} aria-hidden="true" /><span className="focus-search-history-trigger__label">History</span></button> : null}
            </>}
            options={filterOptions} />
          {!mapMode ? <FocusScanActions active={taskScanVisible} order={projectOrder.by} onOrderChange={by => setProjectOrder(current => ({ by, revision: current.revision + 1 }))} onRefreshCards={() => setCardOrderRevision(value => value + 1)} onOpenLocation={onSelectLocation} /> : null}
          {!mapMode && deriveSelection.size ? <button type="button" className="focus-derive-selection-clear" onClick={() => setDeriveSelection(new Map())}
            aria-label={`Clear Derive selection, ${deriveSelection.size} selected`}>{deriveSelection.size} selected <ClearSearchIcon size={12} aria-hidden="true" /></button> : null}
          </>}
        </div>
      </div>
    </FocusToolbar>
    {workspaceVisible ? <SourceCloseFeedback active placement="focus-toolbar" /> : null}
    <div ref={focusLayoutRef} className="global-focus-layout" data-addressing-map={mapMode || undefined}>
      <div className="global-board-main global-focus-main" data-agent-reveal={!mapMode && !workfaceScan && agentReveal ? true : undefined}>
      {sourceFacts.readers}
      {!workfaceScan ? <FocusActiveFiltersBar value={filters} projectNames={projectNameById} onChange={changeFilters} onClearFilters={() => setAllTimelineProjects(false)} /> : null}
      {workfaceScan && visible && onOpenWorkface ? <FocusWorkfaces catalog={navigationCatalog} workspaces={config?.workspaces ?? NO_WORKFACE_WORKSPACES}
        bindings={originContent.bindings} filter={workfaceFilter} currentReference={currentReference} onOpen={openWorkface}
        scrollTop={workfaceScrollTop} directoryIssue={directoryIssue} projectAction={project => workfaceLauncherKeys.has(project.key)
          ? <FocusProjectLauncherButton project={{ key: project.key, name: project.name }} onOpen={openProjectLauncher} /> : null} /> : null}
      {!workfaceScan && agentReveal ? <div className="focus-agent-reveal" role="status" aria-label="Focus Agent reveal">
        <span>{revealedContext ? revealOutsideFilters ? 'Showing ' + revealedContext.context.name + ' outside current filters.' : 'Located ' + revealedContext.context.name + '.'
          : 'Original Context is unconfirmed · ' + agentReveal.hostId + ' · ' + agentReveal.agentSessionId + '. The current filters and work are kept.'}</span>{' '}
        <Button type="button" onClick={clearReveal}>End reveal</Button>
      </div> : null}
      {!mapMode && !workfaceScan && separateReveal && revealedContext ? <div className="focus-agent-reveal-card" ref={separateRevealRef} data-focus-reveal-scroll>
        <WorkbenchPresentationContext.Provider value={cardPresentation}>
          <FocusContextCards list={list} contexts={[revealedContext.context]} viewport={cardViewport} scrollRef={separateRevealRef} visible={visible && documentActive}
            selectedId={null} selectedKey={selectedContextKey} revealRequest={agentReveal} onRevealed={finishReveal}
            goalLinks={goalLinks} identities={contextIdentities} onSelect={revealedContext.lane === 'execution' ? selectCardExecutionSession : () => {}} />
        </WorkbenchPresentationContext.Provider>
      </div> : null}
      {!workfaceScan && trimmedQuery ? <div className="focus-search-segments" role="tablist" aria-label="Search result views">
        <button type="button" role="tab" className="focus-search-segment" data-focus-search-segment="contexts" aria-selected={activeSearchSegment === 'contexts'} onClick={() => setManualSegment('contexts')}>
          <span>Contexts</span><span className="focus-search-segment__count">{contextsMatchCount}</span>
        </button>
        <button type="button" role="tab" className="focus-search-segment" data-focus-search-segment="locations" aria-selected={activeSearchSegment === 'locations'} title="Open locations and objects, independent of context filters" onClick={() => setManualSegment('locations')}>
          <span>Locations</span><span className="focus-search-segment__count">{locationsMatchCount}</span>
        </button>
        <button type="button" role="tab" className="focus-search-segment" data-focus-search-segment="history" aria-selected={activeSearchSegment === 'history'} title="Recorded conversations and conversation body search" onClick={() => setManualSegment('history')}>
          <span>History</span><span className="focus-search-segment__count">{historySegmentCount}</span>
        </button>
      </div> : null}
      {!workfaceScan && searchResult?.issue ? <p role="status" className="focus-search-results__issue">{searchResult.issue}</p> : null}
      {!workfaceScan && trimmedQuery && activeSearchSegment === 'locations' && searchResult && searchNames ? (locationsMatchCount > 0 ? <FocusSearchLocations embedded hideIssue query={trimmedQuery} sections="locations" result={searchResult}
        onCopyLink={copySearchLink}
        activeAddress={activeLocationAddress}
        activeIdForAddress={address => address === activeLocationAddress ? activeSearchOptionId : undefined}
        groupKeyLocation={location => searchNames.locationGroups.get(location.address) ?? null}
        nameLocation={location => searchNames.locations.get(location.address)}
        nameUnplaced={object => object.kind === 'zone' ? searchNames.unplaced.get(object.id) : undefined}
        describeLocation={location => searchNames.descriptions.get(location.address) ?? 'Original location'}
        onSelect={selectSearchLocation} /> : <p className="focus-project-lanes__empty"><span>No open locations or spatial objects match “{trimmedQuery}”.</span></p>) : null}
      {!workfaceScan ? <FocusHistorySearch embedded={Boolean(trimmedQuery) && activeSearchSegment === 'history'} hidden={Boolean(trimmedQuery) && activeSearchSegment !== 'history'} search={historySearch} active={taskSearchVisible} onClose={closeHistorySearch} /> : null}
      {!workfaceScan && trimmedQuery && activeSearchSegment === 'history' ? <div className="focus-search-history-view" hidden={historyOpen}>
        <div className="focus-search-history-banner">
          <span>Search retained conversation text for “{trimmedQuery}”</span>
          <Button type="button" onClick={event => startHistorySearch(event.currentTarget)}>Search history</Button>
        </div>
        {searchResult && searchNames && historySourcesCount > 0 ? <FocusSearchLocations embedded hideIssue hidden={historyOpen} query={trimmedQuery} sections="history" result={searchResult}
          onCopyLink={copySearchLink}
          activeSourceKey={activeSourceKey}
          activeIdForSource={sourceKey => sourceKey === activeSourceKey ? activeSearchOptionId : undefined}
          onRead={(source, trigger, name) => {
            historyOrigin.current = trigger
            setManualSegment('history')
            historySearch.start(source, name)
          }}
          nameSource={source => searchNames.sources.get(JSON.stringify([source.hostId, source.agentSessionId]))}
          describeLocation={location => searchNames.descriptions.get(location.address) ?? 'Original location'}
          onSelect={selectSearchLocation} /> : <p className="focus-project-lanes__empty"><span>No recorded conversation names match “{trimmedQuery}”. Search history to scan full conversation text.</span></p>}
      </div> : null}
      {!mapMode && !workfaceScan && !filtering && pmoAttention.length ? <button type="button" className="focus-pmo-attention" onClick={() => openMoteContext(pmoAttention[0]!)}><span className="focus-pmo-attention__identity"><SpaceObjectIcon kind="mote" name={moteIdentity.name} manualIcon={moteIdentity.icon} avatarWorkspaceId={moteIdentity.avatarWorkspaceId} avatarTopicId={moteIdentity.avatarTopicId} avatarObjectKey={moteIdentity.avatarObjectKey} /><span>Mote</span><strong>{moteIdentity.name}</strong><span>· {pmoAttention.length} to review</span></span><span>Open context</span></button> : null}
      {mapTarget ? <div className="focus-addressing-map" hidden={!mapMode || !showingContexts}>
        <AgentCollaborationMap request={mapTarget} active={addressingVisible && mapMode && showingContexts}
          addressing={{ history: catalogue, scope: mapScope, creation, tools: mapTools, reading: mapReading, selected: mapContext ? {
            hostId: mapContext.control?.hostId ?? mapContext.hostId, agentSessionId: mapContext.control?.agentSessionId ?? mapContext.id
          } : undefined, onSelect: setMapAddress, locate: mapLocate, onSelectWorkface: mapExpanded ? undefined : selectMapWorkface }}
          onViewInFocus={(subject, presentationSessionId) => useAppStore.getState().revealFocusAgent(subject, presentationSessionId)}
          onOpen={openMapWorkface} />
      </div> : null}
      {executionRows.length === 0 && retainedProjects.length === 0 && coordinationContexts.length === 0 && !moteChoices ? (!mapMode && !workfaceScan && showingContexts && <div className="global-agents-empty" role="status"><ThemeObjectTeamIcon size={20} /><strong>No execution contexts yet</strong><span>Open an Agent from a Workspace to make it appear here.</span></div>) : <div className="global-board-columns" aria-label="Filtered Focus contexts" hidden={mapMode || workfaceScan || !showingContexts}>
        <FocusSavedHistory catalogue={catalogue} visible={taskScanVisible && documentActive}><div className="focus-project-board">
          <WorkbenchPresentationContext.Provider value={cardPresentation}><div className="focus-project-board__live" onClickCapture={rememberFocusCardPlacement} data-empty={!hasBoardLanes && !leadingResults || undefined}>
            {hasBoardLanes || leadingResults ? <FocusProjectLanes interactionTimes={interactionTimes} resourceMenus onLaunch={openProjectLauncher} renderDiscussion={(lane, slot) => <FocusGroupDiscussion lane={lane} contexts={filterContexts} selection={deriveSelection} origin={slot.origin} active={slot.active && visible && documentActive} container={slot.container} />} quietLanes={quietLanes} protectedLanes={protectedLanes} forceExpanded={filtering} revealedLaneIds={revealedLaneIds} leading={leadingResults} visible={visible && documentActive} origins={laneOrigins} lanes={boardLanes} boardHistory={boardHistory} revealHistory={Boolean(trimmedQuery)} onRead={readProjectHistory} selectedProjectKey={filters.projects.length === 1 ? filters.projects[0]!.id : 'all'} currentLaneId={displayedCurrentLaneId} revealRequestId={agentReveal?.pending ? agentReveal.requestId : undefined} onSelect={key => setFilters(value => ({ ...value, projects: [{ id: key, name: projectOptions.find(option => option.id === key)?.name ?? key }] }))} renderLane={laneRows} rowsRef={boardRowsRef}
              rowsOverlay={boardActive && (cardRelations?.edges.length || !list && selectedCreationKey && filteredIds.has(selectedCreationKey))
                ? <FocusCardRelations creations={cardRelations} contexts={executionRows} selected={selectedCreationKey && filteredIds.has(selectedCreationKey) ? mapContext : undefined} list={list} runtimeByHost={sourceFacts.runtimeByHost} /> : null} /> : null}
            {filtered.length === 0 && filteredRetainedProjects.length === 0 && sortedCoordination.length === 0 ? <p className="focus-project-lanes__empty">
              <span>No contexts match these local filters.</span>
              {trimmedQuery && locationsMatchCount > 0 ? <button type="button" className="focus-project-lanes__switch" onClick={() => setManualSegment('locations')}>View {locationsMatchCount} {locationsMatchCount === 1 ? 'location' : 'locations'}</button> : null}
              {trimmedQuery && historySegmentCount > 0 ? <button type="button" className="focus-project-lanes__switch" onClick={() => setManualSegment('history')}>View History ({historySegmentCount})</button> : null}
              {filtering ? <button type="button" className="focus-project-lanes__clear" onClick={clearLocalFilters}>Clear filters</button> : null}
            </p> : null}
          </div></WorkbenchPresentationContext.Provider>
          <FocusRetainedProjects projects={pastProjects} total={pastProjects.length} onRead={readProjectHistory} />
        </div></FocusSavedHistory>
      </div>}
      </div>
    {showWorkspace ? <><div
      className="focus-workspace-resize-handle"
      hidden={mapExpanded} inert={mapExpanded}
      role="separator"
      tabIndex={0}
      aria-label="Resize Focus workspace"
      aria-orientation="vertical"
      aria-valuemin={38}
      aria-valuemax={76}
      aria-valuenow={Math.round(workspaceRatio * 100)}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        resizingFocusRef.current = true
        document.body.style.cursor = 'col-resize'
        document.body.style.userSelect = 'none'
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') { event.preventDefault(); adjustWorkspaceRatio(workspaceRatio + 0.02) }
        if (event.key === 'ArrowRight') { event.preventDefault(); adjustWorkspaceRatio(workspaceRatio - 0.02) }
        if (event.key === 'Home') { event.preventDefault(); adjustWorkspaceRatio(0.38) }
        if (event.key === 'End') { event.preventDefault(); adjustWorkspaceRatio(0.76) }
      }}
    /><aside className="global-session-workspace" aria-label="Focus workspace" hidden={mapExpanded} inert={mapExpanded}>
      {projectLauncher ?? (sourceChoices ? <div className="focus-location-choices" role="group" aria-label="Choose original workface">
        <p>Choose the exact workface for this Agent.</p>{sourceChoices.locations.map(location => <Button type="button" className="focus-location-choice" key={JSON.stringify(location)} onClick={() => { sourceChoices.choose(location); setSourceChoices(null) }}><strong>Tab {location.tabId}</strong><small>Region {location.regionId}</small>{location.originalPosition ? <small>Group {location.originalPosition.groupId} · {location.originalPosition.displayWorkspaceId}</small> : null}</Button>)}
        <Button type="button" onClick={() => setSourceChoices(null)}>Dismiss location choices</Button>
      </div> : projection
        ? <div className="focused-tab-workspace" data-focus-tab-id={selectedTab?.id} data-focus-workface-level={projection.entity.kind}
          data-focus-zone-id={projection.entity.kind === 'zone' ? projection.entity.zoneId : undefined}>
          {directoryIssue || presentation?.issue ? <ServiceWindowNotice
            disclosure={{ scope: JSON.stringify([projection.presentationId, projection.displayWorkspaceId, projection.entity, projection.selection]),
              id: 'focus-workface-directory', cause: JSON.stringify([directoryIssue, presentation?.issue]), visible: workspaceVisible }}
            title="Workface location unconfirmed" notice={{ kind: 'indeterminate', notice: {
              step: 'Focus work surface directory', mode: [directoryIssue, presentation?.issue].filter(Boolean).join('\n'),
              restore: 'The original work surface remains available. Recheck its current location to confirm the Space and Zone.'
            } }} inlineActions={presentation?.issue && projection.selection[0] ? <Button type="button"
              onClick={() => (onSelectLocation ?? projection.onSelect)(projection.selection[0]!)}>Use current location</Button> : null} /> : null}
          <WorkspaceWorkbench workspaceId={projection.displayWorkspaceId} projection={projection}
            viewOwnership="projection" viewTargets={viewTargets} visible={workspaceVisible} />
        </div>
        : presentation?.issue || directoryIssue
          ? <div className="global-session-workspace__empty focus-location-recovery">
            {placeless ? <FocusUnplacedSession key={placeless.id} session={placeless}
              name={ordinaryRows.find(row => row.id === placeless.id)?.name ?? placeless.label}
              issue={presentation!.issue!} retainedTab={Boolean(tabForFocusedSession(tabs, placeless.id))}
              hasWorkspace={Boolean(workspaceForSession(config, placeless, scratchTopicsForConfig(config, topicSnapshots)))}
              onOpen={() => openPlaceless(placeless.id)} /> : <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
              step: 'Focus work surface', mode: directoryIssue ?? presentation!.issue!,
              restore: 'Choose a confirmed location. The original Session and work surfaces are retained.'
            } }} />}
            {presentation?.references.length ? <div className="focus-location-choices" aria-label="Choose Focus location">{presentation.references.map(reference => {
              const layout = layouts[reference.displayWorkspaceId]
              const groupIndex = layout ? groupIds(layout.root).indexOf(reference.groupId) : -1
              return <FocusLocationChoice key={JSON.stringify(reference)} reference={reference}
                workspaceName={config?.workspaces.find(workspace => workspace.id === reference.displayWorkspaceId)?.name ?? 'Original Space'}
                groupIndex={groupIndex}
                onSelect={() => onSelectLocation ? onSelectLocation(reference) : selectedId ? focusExecutionSession(selectedId, reference) : undefined} />
            })}</div> : null}
          </div>
          : presentation?.unselected ? <div className="global-session-workspace__empty" data-focus-unselected>
            <strong>Choose a work surface</strong><span>Select a context or Region to continue here.</span>
          </div> : <><AgentTopologySummary sessionIds={selectedSessionIds} sessions={selectedSession ? [selectedSession] : []} tabs={tabs} config={config} /><SessionObservationRegions sessionIds={selectedSessionIds} contextId={`agent:${selectedId}`} /></>)}
    </aside></> : null}
    </div>
    <div ref={setMapReading} className="focus-map-reading" hidden={!mapMode || !showingContexts} />
    <div className="focus-addressing-history" hidden={mapMode}><RecentFocusTimeline projectScope={timelineProjectScope} onToggleProjectScope={!filters.projects.length && timelineProject ? toggleTimelineProjects : undefined} entries={executionHistory} currentSessionId={selectedId} currentContext={currentContext} contexts={executionRows} lanes={allLanes} hierarchy={facts} onSelect={focusExecutionSession} onSelectContext={selectTimelineContext} onReveal={revealFocusRecord} historyWindowRequest={historyWindowRequest} catalogue={catalogue} visible={visible}
      sourceStatus={sourceStatus} /></div>
    {visible && requestId ? <AttentionRequestPanel sessionId={requestId} onClose={() => setRequestId(null)} onReturnFocus={() => {
      if (useAppStore.getState().mainSurface === 'agents') searchRef.current?.focus()
    }} onSessionChange={focusExecutionSession} /> : null}
  {sourceClose.dialog}
  </section></FocusListActivityContext.Provider></SpaceSourceReaders>
}

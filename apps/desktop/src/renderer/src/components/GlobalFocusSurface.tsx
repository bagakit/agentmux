import { selectFocusAgent, snapshotFocusAgent, type SelectedFocusAgent } from '../lib/focus-selection'
import { FocusReplyHistory } from './FocusReplyPage'
import { FocusSelectionTools } from './FocusSelectionTools'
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
import { scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from 'react'
import { agentRegionExecution, agentRegionLocationsKnown, currentCoreSpatialGraph, useAppStore, type AppState } from '../store'
import { useShallow } from 'zustand/react/shallow'
import { changedTimelineIds } from '../lib/session-timeline-patch'
import { shallow } from 'zustand/shallow'
import { createFocusProjectionSelector, agentContextForSession, retainedFocusContext, type FocusContext } from '../lib/focus-context'
import { createFocusSourceMemberSelector, currentFocusSourceAccess, type FocusSourceMember } from '../lib/focus-source-model'
import { focusAgentCreations, focusCreationDirectory, focusSelectedCreations } from '../lib/focus-agent-creations'
import { focusMapSubject, useFocusMapRoute } from '../lib/use-focus-map-route'
import { AgentCollaborationMap } from './AgentCollaborationMapEntry'
import { rememberFocusCardPlacement } from './FocusCardConnections'
import { FocusCardRelations, FocusRelationScope } from './FocusCardRelations'
import { createFocusCardViewport, FocusContextCards } from './FocusContextCards'
import { useFocusHierarchy } from '../lib/use-focus-hierarchy'
import { deriveFocusProjectLanes, deriveRetainedFocusProjects, focusProjectMembers, retainedFocusProjectVisits, isRecentFocusProject, focusWorkspaceProject, focusProjectKey, focusLanesByContext, type FocusProjectLane } from '../lib/focus-project-lanes'
import { useFocusHistorySources } from '../lib/focus-history-sources'
import { tabForFocusedSession, type ExecutionFocusPresentation } from '../lib/focus-tab-projection'
import { FocusUnplacedSession } from './FocusUnplacedSession'
import { AttentionRequestPanel } from './AttentionRequestPanel'
import { SessionObservationRegions } from './SessionObservationRegions'
import { AgentTopologySummary } from './AgentTopologySummary'
import { FocusProjectLanes, FocusRetainedProjects } from './FocusProjectLanes'
import { useFocusProjectLauncher } from './FocusProjectLauncher'
import { FocusSavedHistory } from './FocusSavedTaskRow'
import { FocusScanLaneContent } from './FocusScanLaneContent'
import { FocusWorkfaceControls, FocusWorkfaces, type FocusWorkfaceFilter, type FocusWorkfaceOpen } from './FocusWorkfaces'
import type { FocusWorkfaceKind } from '../lib/focus-workfaces'
import { filterFocusScanLanes, focusScanProjectFilters, focusScanPreferenceKey, focusScanProjectKey, focusTopicContextKey, type FocusTopicHeading } from '../lib/focus-collection-lanes'
import { focusTimelineLanes, type FocusTimelineOrderSubject } from '../lib/focus-history-timeline'
import type { FocusScanPointer } from '../lib/focus-scan-interaction'
import { useFocusCollectionLanes } from '../lib/use-focus-collection-lanes'
import { useFocusCardOrder, type FocusGroupChanges } from '../lib/use-focus-card-order'
import { useFocusOrderChoice, useFocusProjectOrder } from '../lib/use-focus-project-order'
import { FocusGroupDiscussion } from './FocusGroupDiscussion'
import { focusVisitTimes, focusQuietProject } from '../lib/focus-attention'
import { focusLaneOrigins } from '../lib/focus-lane-origin'
import { EMPTY_FOCUS_FILTERS, focusInteractionTime, focusMatchesProject, focusMatchesTypes, type FocusFilters as FocusFilterSelection } from '../lib/focus-filters'
import { useFocusTaskFilter } from '../lib/use-focus-task-filter'
import { FocusRenameScope, useFocusRenameEditors, useFocusRenames } from '../lib/use-focus-renames'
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
import { useFocusTaskSearch } from './useFocusTaskSearch'
import { createFocusGoalLinksSelector } from '../lib/focus-goal-links'
import { focusSearchCatalog, searchFocus } from '../lib/focus-search'
import { compareFocusSearchTier } from '../lib/focus-search-presentation'
import { focusScanContexts, focusTaskSearchOptions } from '../lib/use-focus-search-navigation'
import { FocusSourceStatus } from './FocusSourceStatus'
import { projectRailNavigation } from '../lib/workspace-projects'
import { RecentFocusTimeline } from './RecentFocusTimeline'
import type { RevealConversationItem } from '../lib/mailbox-message-navigation'
import { openMoteSession } from '../lib/open-mote-session'
import { executionFocusSessionId, focusLaneForSession } from '../lib/agent-focus'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { agentSessionPresentationIndex, uniqueSessionPresentation } from '../lib/session-presentation'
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

const DisclosureIcon = semanticIconComponent('navigation.disclosure')
const ThemeObjectTeamIcon = semanticIconComponent('object.team')
const WorkfacesIcon = semanticIconComponent('object.tab')
const ExpandMapIcon = semanticIconComponent('layout.close-right')
const RestoreWorkspaceIcon = semanticIconComponent('layout.open-right')
const TaskScanIcon = semanticIconComponent('object.clipboard')
const NO_WORKFACE_WORKSPACES = [] as const
const inactive = () => () => {}
const MOTE_COORDINATION_DEFAULT_LIMIT = 6
const COORDINATION_BUCKET_RANK: Record<FocusContext['bucket'], number> = { attention: 0, working: 1, results: 2, idle: 3 }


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

export function GlobalFocusSurface({ presentation, currentReference = null, directoryIssue = null, viewTargets, regionOnly, onToggleRegion, workspaceOpen, workspaceRef, mapExpanded = false, onMapExpandedChange, onCloseWorkspace, onSelectContext, onSelectCard, onSelectLocation, onOpenWorkface, visible: hostVisible = true }: {
  visible?: boolean
  workspaceOpen?: boolean
  workspaceRef?: Ref<HTMLDivElement>
  mapExpanded?: boolean
  onMapExpandedChange?: (expanded: boolean) => void
  onCloseWorkspace?: (() => void) | undefined
  onSelectContext?: ((id: string, reference?: WorkbenchProjectionSelection) => boolean | void) | undefined
  onSelectCard?: ((id: string, click: WorkfaceClickTiming) => void) | undefined
  onSelectLocation?: ((reference: WorkbenchProjectionSelection, intent?: 'confirm-location') => boolean | void) | undefined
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
  const editors = useFocusRenameEditors()
  const focusProjection = useAppStore(state => contextSelector(state, addressingVisible, trimmedQuery ? 'full' : 'metadata',
    mapMode || filtering || inspectingFilters || editors.editingCoordination))
  const { contexts: ordinaryRows, laneContexts: ordinaryLaneContexts, coordinationContexts } = focusProjection
  const [sourceChoices, setSourceChoices] = useState<{ locations: FocusContextAccess['locations']; choose(location: FocusContextAccess['locations'][number]): void } | null>(null)
  const chooseSourceLocation = useCallback((request: NonNullable<typeof sourceChoices>) => {
    dismissProjectLauncher(); setSourceChoices(request)
  }, [dismissProjectLauncher])
  const observedProjectLanes = useRef<readonly FocusProjectLane[]>([])
  const recordSourceFocus = useCallback((context: FocusSourceMember) => {
    const memberships = observedProjectLanes.current.filter(lane => lane.contextRefs.some(ref => ref.hostId === context.hostId && ref.id === context.id))
    const project = memberships.length === 1 ? memberships[0] : undefined
    useAppStore.getState().focusExecutionSession(context.id, undefined, { navigate: false, identity: {
      name: context.name, kind: context.kind, providerId: context.providerId, hostId: context.hostId, workspacePath: context.workspacePath,
      ...(context.access ? { source: context.access.identity } : {}),
      ...(project ? { project: { id: project.projectId, name: project.name } } : {})
    } })
  }, [])
  const sourceClose = useSourceWorkbenchClose()
  const sourceMembers = useMemo(createFocusSourceMemberSelector, [])
  const members = sourceMembers(focusProjection)
  const sourceFacts = useFocusSources({ visible: addressingVisible, contexts: members, onFocusContext: recordSourceFocus, onChooseLocation: chooseSourceLocation,
    onCloseOriginal: sourceClose.requestOriginal, ...(onSelectLocation ? { onSelectLocation } : {}) })
  const executionRows = useMemo(() => sourceFacts.contexts.length ? [...ordinaryRows, ...sourceFacts.contexts] : ordinaryRows, [ordinaryRows, sourceFacts.contexts])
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
  const focusVisits = useMemo(() => focusVisitTimes(executionHistory, Date.now(), sourceFacts.aliases), [executionHistory, sourceFacts.aliases])
  const cardPresentation = useMemo(() => ({ active: taskScanVisible, retainedRegionId: null }), [taskScanVisible])
  const catalogue = useFocusHistorySources(addressingVisible, undefined, Boolean(trimmedQuery || mapMode || agentReveal))
  const originalGraph = useAppStore(currentCoreSpatialGraph)
  const creationDirectory = useMemo(() => focusCreationDirectory(catalogue.sources, config?.hosts, sourceFacts.runtimeByHost, originalGraph),
    [catalogue.sources, config?.hosts, sourceFacts.runtimeByHost, originalGraph])
  const creation = useMemo(() => focusAgentCreations(creationDirectory, executionRows), [creationDirectory, executionRows])
  const focusPmoSession = useAppStore(state => state.focusPmoSession)
  const storedFocusExecutionSession = useAppStore((state) => state.focusExecutionSession)
  const executionTargets = useRef({ contexts: sourceFacts.contexts, aliases: sourceFacts.aliases, ordinaryRows })
  executionTargets.current = { contexts: sourceFacts.contexts, aliases: sourceFacts.aliases, ordinaryRows }
  const acceptTaskSelection = useCallback(() => {
    dismissProjectLauncher()
    clearReveal()
    setMapAddress(null)
    setSourceChoices(null)
  }, [dismissProjectLauncher, clearReveal])
  const selectSource = useCallback((access: FocusContextAccess) => {
    acceptTaskSelection()
    access.select()
  }, [acceptTaskSelection])
  const focusExecutionSession = useCallback((id: string, reference?: WorkbenchProjectionSelection, click?: WorkfaceClickTiming) => {
    const source = executionTargets.current.contexts.find(context => context.id === id)?.access
    if (source && !reference) return selectSource(source)
    const aliases = executionTargets.current.aliases.get(focusContextIdentityKey(executionTargets.current.ordinaryRows.find(context => context.id === id)?.hostId ?? '', id))
    if (!reference && aliases) {
      const current = useAppStore.getState()
      const hasOriginalPosition = workbenchSelectionCatalog(current).locations.some(location => {
        const region = current.tabs[location.tabId]?.regions[location.regionId]
        return (region?.kind === 'agent' || region?.kind === 'terminal') && region.sessionId === id
      })
      if (!hasOriginalPosition) return selectSource(aliases)
    }
    const applied = click && onSelectCard ? onSelectCard(id, click)
      : onSelectContext ? onSelectContext(id, reference)
      : storedFocusExecutionSession(id, reference, { placeRunning: !directoryIssue })
    // A local Session selection can succeed while navigation still needs an exact occurrence.
    const state = useAppStore.getState()
    if (applied !== false || !reference && state.agentFocus.execution.sessionId === id &&
        uniqueSessionPresentation(state.sessions, id)) acceptTaskSelection()
    return applied
  }, [acceptTaskSelection, selectSource, onSelectContext, onSelectCard, storedFocusExecutionSession, directoryIssue])
  const selectCardExecutionSession = useCallback((id: string, click?: WorkfaceClickTiming) =>
    focusExecutionSession(id, undefined, click), [focusExecutionSession])
  const selectTimelineContext = useCallback((context: FocusContext, click?: WorkfaceClickTiming) => {
    if (context.access) return selectSource(context.access)
    focusExecutionSession(context.id, undefined, click)
  }, [selectSource, focusExecutionSession])
  const openOriginalAgent = useCallback((context: FocusContext, click?: WorkfaceClickTiming) => {
    const state = useAppStore.getState()
    if (context.access) {
      const current = currentFocusSourceAccess(context.access.identity, executionTargets.current)
      if (current) return selectSource(current)
    } else {
      const original = uniqueSessionPresentation(state.sessions, context.id)
      if (context.control && original?.kind === 'agent' && original.control.hostId === context.control.hostId &&
          original.control.agentSessionId === context.control.agentSessionId) return selectTimelineContext(context, click)
    }
    state.reportError(new Error('This original Agent is unavailable. Your current work is kept.'), { kind: 'indeterminate' })
  }, [selectSource, selectTimelineContext])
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
  const [moteCollapsed, setMoteCollapsed] = useState(false)
  const [moteExpanded, setMoteExpanded] = useState(false)
  useEffect(() => { setMoteExpanded(false) }, [trimmedQuery, filters])
  const [requestId, setRequestId] = useState<string | null>(null)
  const [historyWindowRequest, setHistoryWindowRequest] = useState<{ at: number; sequence: number }>()
  const [workspaceRatio, setWorkspaceRatio] = useState(0.618)
  const searchRef = useRef<HTMLInputElement | null>(null)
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
  const { choice: projectOrder, controls: orderControls } = useFocusOrderChoice(config?.focus?.projects)
  const separateRevealRef = useRef<HTMLDivElement>(null)
  const filterContexts = useMemo(() => coordinationContexts.length ? [...executionRows, ...coordinationContexts] : executionRows, [executionRows, coordinationContexts])
  const scanInteraction = useRef<FocusScanPointer>({})
  const navigationCatalog = useAppStore(workbenchSelectionCatalog)
  const identitySelector = useMemo(createFocusContextIdentitySelector, [])
  const locationsKnown = useAppStore(agentRegionLocationsKnown)
  const lastIdentities = useRef<ReturnType<typeof identitySelector>>({ placements: new Map(), get: () => undefined })
  // Map and list share the same project filters, even before a list is opened.
  if (addressingVisible) lastIdentities.current = identitySelector(navigationCatalog, tabs, focusProjection, config, layouts,
    agentRegionExecution, locationsKnown, originalGraph, sourceFacts.identities)
  const contextIdentities = lastIdentities.current
  const { placements } = contextIdentities
  const allLanes = useMemo(() => deriveFocusProjectLanes(sourceFacts.contexts.length ? [...ordinaryLaneContexts, ...sourceFacts.contexts] : ordinaryLaneContexts, config, facts, placements, Date.now(), topicSnapshots, projectOrder.visit.current?.openedAt),
    [ordinaryLaneContexts, sourceFacts.laneRevision, config, facts, topicSnapshots, placements])
  observedProjectLanes.current = allLanes
  const coordinationLanes = useMemo(() => deriveFocusProjectLanes(coordinationContexts, config, undefined, placements, Date.now(), topicSnapshots), [coordinationContexts, config, topicSnapshots, placements])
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
  const laneOrigins = useMemo(() => focusLaneOrigins(filterLanes, navigationCatalog, surveyItems, originContent, placements), [laneMembership, navigationCatalog, surveyItems, originContent, placements])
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
  const previousVisits = useRef<ReturnType<typeof retainedFocusProjectVisits> | null>(null)
  const retained = useMemo(() => {
    const next = retainedFocusProjectVisits(executionHistory, membership)
    const previous = previousVisits.current
    // Opening a current card adds a visit excluded from saved projects. Keep their
    // Timeline reader while the same ordered observations survive.
    if (previous && previous.visits.length === next.visits.length &&
      next.visits.every(({ entry }, index) => entry === previous.visits[index]!.entry)) return previous
    previousVisits.current = next
    return next
  }, [executionHistory, membership])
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
  // Visits and native task events can both be ahead of the local clock.
  const readProjects = useMemo(() => {
    let projects: ReturnType<typeof deriveRetainedFocusProjects>
    let from = Infinity, until = -Infinity
    return (at: number) => {
      if (from <= at && at < until) return projects
      let next = Infinity
      projects = deriveRetainedFocusProjects(retained, {
        now: at, timelines, sources: catalogue.sources, sourcesAvailable: catalogue.available,
        onFuture: time => { next = Math.min(next, time) }
      })
      from = at
      until = next
      return projects
    }
  }, [retained, timelines, catalogue.sources, catalogue.available])
  const retainedProjects = readProjects(now)
  const searchingMetadata = taskSearchVisible && Boolean(trimmedQuery)
  const searchCatalog = useMemo(() => searchingMetadata ? focusSearchCatalog(navigationCatalog, agentRegionExecution) : null,
    [searchingMetadata, navigationCatalog, executionRows])
  const searchResult = useMemo(() => searchCatalog
    ? searchFocus(trimmedQuery, { rows: filterContexts, lanes: filterLanes, catalog: searchCatalog, sources: catalogue.sources, history: executionHistory, retained: retainedProjects })
    : null, [trimmedQuery, filterContexts, filterLanes, searchCatalog, catalogue.sources, executionHistory, retainedProjects])
  const collectedLanes = useFocusCollectionLanes(allLanes, navigationCatalog, originContent, boardRowsRef, scanInteraction, addressingVisible)
  const projectFilters = useMemo(() => focusScanProjectFilters([...collectedLanes, ...coordinationLanes]), [collectedLanes, coordinationLanes])
  const lanesByContext = useMemo(() => focusLanesByContext(filterLanes), [filterLanes])
  // The common Region choice is independent of both the project filter and Agent MRU.
  const resourceLaneIds = new Set(currentSurface && currentSurface.kind !== 'agent' && currentSurface.kind !== 'terminal'
    ? filterLanes.filter(lane => lane.workspaceId === currentSurface.workspaceId
      && lane.hostId === config?.workspaces.find(workspace => workspace.id === currentSurface.workspaceId)?.hostId
      && lane.topicId === (tabs[currentReference!.tabId]?.topicId ?? null)).map(lane => lane.id) : [])
  const currentContextKey = currentContext ? focusTopicContextKey(currentContext.hostId, currentContext.id) : undefined
  const locations = currentContextKey ? placements.get(currentContextKey)?.locations : undefined
  const currentLanes = currentContextKey && locations?.status === 'confirmed' ? (lanesByContext.get(currentContextKey) ?? []).filter(lane =>
    locations.occurrences.some(occurrence =>
      occurrence.display.workspaceId === lane.workspaceId && occurrence.display.workspaceId === currentReference?.displayWorkspaceId &&
      occurrence.display.groupId === currentReference.groupId && occurrence.display.tabId === currentReference.tabId && occurrence.display.regionId === currentReference.regionId)) : []
  const currentLaneId = currentContext ? currentLanes.length === 1 ? currentLanes[0]!.id : null
    : resourceLaneIds.size === 1 ? resourceLaneIds.values().next().value ?? null : null
  const localHosts = useMemo(() => new Set(config?.hosts.filter(host => host.kind === 'local').map(host => host.id)), [config?.hosts])
  const interactionDuration = filters.interactionMinutes === undefined ? undefined : filters.interactionMinutes * 60_000
  const groupInteractions = projectOrder.order === 'interaction'
  const observedTimes = groupInteractions || interactionDuration !== undefined ? new Map<string, number>() : undefined
  if (observedTimes) for (const row of filterContexts) {
    const at = focusInteractionTime(row, focusVisits, localHosts, now)
    if (at) observedTimes.set(focusTopicContextKey(row.hostId, row.id), at)
  }
  // The optional group order must not change the card filter or card ordering.
  const interactionTimes = interactionDuration === undefined ? undefined : observedTimes
  const { matched, filterOptions } = useFocusTaskFilter({
    rows: filterContexts, filters, contextKeys: searchResult?.contextKeys, lanes: lanesByContext, origins: laneOrigins,
    projects: projectFilters, retained: retainedProjects, hosts: config?.hosts, interactions: interactionTimes, duration: interactionDuration,
    now, visible: taskSearchVisible, inspecting: inspectingFilters,
  })
  const { compareCards, observedGroupChange, unreadGroupChange, acknowledgeGroupChange } = useFocusCardOrder(filterContexts, surfaceVisible, interactionTimes, cardOrderRevision, now)
  const revealRow = revealedContext?.lane === 'execution' ? revealedContext.context : null
  const executionIds = coordinationContexts.length ? new Set(executionRows.map(row => focusTopicContextKey(row.hostId, row.id))) : null
  const matchedExecution = executionIds ? matched.filter(row => executionIds.has(focusTopicContextKey(row.hostId, row.id))) : matched
  const coordinationResults = filtering && executionIds ? matched.filter(row => !executionIds.has(focusTopicContextKey(row.hostId, row.id))) : []
  const revealOutsideFilters = Boolean(revealedContext && !matched.includes(revealedContext.context))
  const separateReveal = revealedContext && (revealedContext.lane !== 'execution' || revealOutsideFilters)
  const filtered = revealRow && !separateReveal && !matchedExecution.includes(revealRow) ? [...matchedExecution, revealRow] : matchedExecution
  const selected = sourceSelection?.context ?? (shownSessionId && projection?.selection[0]
    ? focusContextAtRegion(executionRows.filter(row => row.id === shownSessionId), projection.selection[0], agentRegionExecution) ?? undefined : undefined)
  const { addressedContext, scope: mapScope, choices: mapChoices } = useFocusMapRoute(
    mapAddress, filterContexts, mapMode && filtering ? matched : null, Boolean(trimmedQuery))
  const mapContext = revealedContext?.context ?? addressedContext ?? selected
  const filteredIds = useShallow((rows: readonly FocusContext[]) => new Set(rows.map(row => focusTopicContextKey(row.hostId, row.id))))(filtered)
  const selectedCreationKey = mapContext ? focusTopicContextKey(mapContext.hostId, mapContext.id) : undefined
  const showCardRelations = !list || Object.values(groupPinPreferences).some(pins => pins.length > 0)
  const relationSubject = mapContext ?? currentContext
  const relationKey = relationSubject && focusContextIdentityKey(relationSubject.hostId, relationSubject.id)
  const relations = useMemo(() => relationKey && visible ? focusSelectedCreations(creation, relationKey, filteredIds) : undefined,
    [creation, relationKey, filteredIds, visible])
  const cardRelations = showCardRelations && selectedCreationKey ? relations : undefined
  const selectedContextKey = agentReveal && revealedContext ? focusContextIdentityKey(revealedContext.context.hostId, revealedContext.context.id)
    : addressedContext ? focusContextIdentityKey(addressedContext.hostId, addressedContext.id)
    : sourceSelection ? focusContextIdentityKey(sourceSelection.context.hostId, sourceSelection.context.id) : undefined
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
  // Both projections follow the same ordinary rows. A new recap changes neither rank input.
  const orderSubjects = useMemo(() => {
    const subjects = members.map<FocusTimelineOrderSubject>(({ id, hostId, name }, i) =>
      ({ id, hostId, name, lastActivityAt: ordinaryLaneContexts[i]!.lastActivityAt }))
    return sourceFacts.contexts.length ? subjects.concat(sourceFacts.contexts) : subjects
  }, [members, ordinaryLaneContexts, sourceFacts.contexts])
  const timelineLanes = useMemo(() => focusTimelineLanes(collectedLanes, config), [collectedLanes, config])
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
  const { editing, keepRenameLanes, renameCards } = useFocusRenames(editors, filterContexts, searchRef)
  const visibleMembers = useCallback((members: Readonly<typeof collectedLanes>) => keepRenameLanes(members, filterFocusScanLanes(members,
    lane => !filters.projects.length || !!projectFilters.byLane.get(lane.id)?.some(key => focusMatchesProject(key, filters.projects)), filteredIds)),
  [filters.projects, filteredIds, projectFilters, keepRenameLanes])
  const { ordered: boardLanes, refreshable } = useFocusProjectOrder({
    lanes: collectedLanes, visible: taskScanVisible, retainVisit: surfaceVisible, layout: focusLayoutRef, pointer: scanInteraction,
    preferences: config?.focus?.projects, choice: projectOrder, contexts: executionRows, interactions: observedTimes, filter: visibleMembers
  })
  const scansByContext = useMemo(() => focusLanesByContext(boardLanes), [boardLanes])
  const displayedCurrentLaneId = currentLaneId
  const rowsByLane = new Map<string, FocusContext[]>()
  for (const row of filtered) {
    for (const lane of scansByContext.get(focusTopicContextKey(row.hostId, row.id)) ?? []) {
      const rows = rowsByLane.get(lane.id)
      if (rows) rows.push(row)
      else rowsByLane.set(lane.id, [row])
    }
  }
  const quietLanes = new Set(boardLanes.filter(lane => !lane.locationUnconfirmed && !lane.recovery
    && focusQuietProject(rowsByLane.get(lane.id) ?? [], focusVisits, Date.now())).map(lane => lane.id))
  const protectedLanes = new Set(boardLanes.filter(lane => (rowsByLane.get(lane.id) ?? []).some(row =>
    row.bucket === 'attention' || row.bucket === 'working' || row.activitySemantic !== 'idle' || row.runUnobserved || row.detailKind === 'service')).map(lane => lane.id))
  const revealedLanes = agentReveal && revealedContext ? scansByContext.get(focusTopicContextKey(revealedContext.context.hostId, revealedContext.context.id)) : undefined
  const revealedLaneIds = new Set(revealedLanes?.map(lane => lane.id))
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
  const projectOptions = filterOptions.projects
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
    const choices = openMoteSession(id, { ...(exactReference ? { exactReference } : {}), onReturnFocus: () => {
      if (useAppStore.getState().mainSurface === 'agents') searchRef.current?.focus({ preventScroll: true })
    } })
    if (choices) choiceFocusOrigin.current = document.activeElement
    setMoteChoices(choices ?? null)
  }
  const compareSearchCards = useCallback((a: FocusContext, b: FocusContext, changes?: FocusGroupChanges) =>
    compareFocusSearchTier(searchResult, a, b) || compareCards(a, b, changes), [searchResult, compareCards])
  const sortedCoordination = useMemo(() => [...coordinationResults].sort((a, b) =>
    compareFocusSearchTier(searchResult, a, b) || COORDINATION_BUCKET_RANK[a.bucket] - COORDINATION_BUCKET_RANK[b.bucket]
    || compareCards(a, b)), [coordinationResults, searchResult, compareCards])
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
  const projectNameById = useMemo(() => new Map(projectOptions.map(option => [option.id, option.name])), [projectOptions])
  const selectSearchLocation = (location: import('../lib/focus-search').FocusSearchLocation) => {
    if (onSelectLocation) {
      const opened = onSelectLocation(location.reference)
      if (opened !== false) {
        acceptTaskSelection()
        if (mapMode) useAppStore.getState().setFocusView('list')
      }
      return opened
    }
    if (location.sessionId) return focusExecutionSession(location.sessionId, location.reference)
    useAppStore.getState().reportError(new Error('The original location is kept. Its navigation is not confirmed in this view.'))
  }
  const locateMapChoice = (agentId: string) => {
    setMapAddress(agentId)
    setMapLocate({ agentId, token: {} })
  }
  const search = useFocusTaskSearch({
    input: searchRef, query, onQuery: setQuery, visible: taskSearchVisible, workfaceScan, editing,
    result: searchResult, places: { rows: filterContexts, catalog: searchCatalog, tabs, config, layouts },
    sources: catalogue.sources, visits: executionHistory, contextCount: filtered.length + filteredRetainedProjects.length + sortedCoordination.length,
    map: mapMode ? { choices: mapChoices, target: mapTarget, locate: locateMapChoice } : null,
    tasks: () => focusTaskSearchOptions(moteCollapsed ? [] : visibleCoordination, boardLanes, rowsByLane, compareSearchCards),
    openMote: openMoteContext, openLocation: selectSearchLocation,
  })
  const { showingContexts, navigation: searchNavigation } = search
  const { active: activeSearchItem, optionId: activeSearchOptionId } = searchNavigation
  const activeContextKey = activeSearchItem?.kind === 'mote' ? activeSearchItem.key : null
  const boardActive = taskScanVisible && showingContexts && documentActive
  const clearLocalFilters = () => {
    search.clearQuery()
    setFilters(EMPTY_FOCUS_FILTERS)
    setAllTimelineProjects(false)
  }
  // An Agent can belong to several scan groups. A search option or reveal has one presented occurrence.
  const revealScanId = separateReveal ? undefined : revealedLanes?.[0]?.id
  const [deriveSelection, setDeriveSelection] = useState<ReadonlyMap<string, SelectedFocusAgent>>(() => new Map())
  const clearSelection = useCallback(() => setDeriveSelection(new Map()), [])
  // Pin each checked occurrence, including aliases. Never rebind a card unchecked and reselected during review.
  const confirmSelection = useCallback((selection: typeof deriveSelection) => {
    const frozen = new Map(selection)
    let changed = false
    for (const [key, agent] of selection) {
      const snapshot = snapshotFocusAgent(agent)
      if (snapshot !== agent) { frozen.set(key, snapshot); changed = true }
    }
    if (!changed) return selection
    setDeriveSelection(current => {
      if (current === selection) return frozen
      const next = new Map(current)
      for (const [key, agent] of frozen) if (current.get(key) === selection.get(key)) next.set(key, agent)
      return next
    })
    return frozen
  }, [])
  const toggleDeriveSelection = useCallback((context: FocusContext, range?: readonly FocusContext[]) => setDeriveSelection(selection => {
    const remove = selection.has(focusContextIdentityKey(context.hostId, context.id))
    const next = new Map(selection)
    for (const row of range ?? [context]) {
      if (row.kind !== 'agent') continue
      const key = focusContextIdentityKey(row.hostId, row.id)
      if (remove) next.delete(key)
      else if (!next.has(key)) next.set(key, selectFocusAgent(row))
    }
    return next
  }), [])
  const laneRows = (lane: typeof boardLanes[number], heading: ReactNode, compact = false) => {
    const contexts = focusScanContexts(lane, rowsByLane)
    const groupKey = focusScanPreferenceKey(lane)
    const scope = groupKey ? focusAgentPinScope(groupKey) : undefined
    const pinGroup = scope ? pinGroups.get(scope) : undefined
    const saved = scope ? groupPinPreferences[scope] ?? EMPTY_FOCUS_AGENT_PINS : EMPTY_FOCUS_AGENT_PINS
    const savedPins = pinGroup && (saved.length || pinGroup.originalPins.length) ? resolveFocusAgentPins(saved, pinGroup.originalPins) : []
    const matches = focusLanePinEntries(savedPins, contexts, pinGroup?.runtimeByHost)
    const { entries, ordinary, scope: renameScope } = renameCards(lane.id, contexts, matches)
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
      creation, selectedCreations: cardRelations, revealRequest, onRevealed: finishReveal,
      replyLines, pinGroup, onSelect: selectCardExecutionSession, deriveSelection, onToggleDerive: toggleDeriveSelection
    }
    const alignCards = entries.some(entry => entry.mode === 'pinned-only')
    const pinCardWidth = alignCards && laneMetrics.width > 0 ? focusCardColumnWidth(laneMetrics) : undefined
    return <FocusRenameScope.Provider value={renameScope}><FocusScanLaneContent list={list} icons={lane.collection ? spaceObjectIcons : undefined} alignCards={alignCards} lane={lane}
    contexts={contexts} ordinary={ordinary} compareCards={compareSearchCards} observedGroupChange={observedGroupChange} unreadGroupChange={unreadGroupChange}
    heading={heading} metrics={laneMetrics} onGridMounted={onLaneGridMounted} replyLines={replyLines} topicPresentation={topicPresentation}
    pins={pinGroup && entries.length ? topics => <FocusPinnedAgents group={pinGroup} name={lane.collection ? lane.name : lane.labels[0] ?? lane.name}
      entries={entries} count={matches.entries.length} onOpen={openOriginalAgent} searchRef={searchRef} cards={{ ...sharedCards, topics }} cardWidth={pinCardWidth} /> : undefined}
    creation={creation} visibleKeys={filteredIds} revealKey={agentReveal?.pending ? selectedCreationKey : searchKey}
    renderCards={(grouped, _columns, changes, topics, sections, creationRows, toggleCreation) => <FocusContextCards {...sharedCards}
      list={list} contexts={grouped} layoutReady={list || laneMetrics.measured} topics={topics} sections={sections}
      groupChanges={{
        forCard: context => unreadGroupChange(changes.get(focusTopicContextKey(context.hostId, context.id))),
        acknowledge: acknowledgeGroupChange
      }}
      creationRows={creationRows} onToggleCreation={searchKey && toggleCreation ? key => {
        searchNavigation.invalidate()
        toggleCreation(key)
      } : toggleCreation} onOpenRelated={selectTimelineContext} />} /></FocusRenameScope.Provider>
  }
  const coordinationCards = renameCards(null, visibleCoordination)
  const leadingResults = coordinationCards.ordinary.length || moteChoices ? <>
      {coordinationCards.ordinary.length ? <section className="focus-coordination-results" aria-label="Matching Mote coordination contexts" data-collapsed={moteCollapsed || undefined}>
        <header>
          <button type="button" className="focus-coordination-results__toggle" aria-expanded={!moteCollapsed} title="Independent coordination focus" onClick={() => setMoteCollapsed(value => !value)}>
            <DisclosureIcon size={12} aria-hidden="true" />
            <ThemeObjectTeamIcon size={13} aria-hidden="true" />
            <strong>Mote coordination</strong>
            <span className="focus-coordination-results__count">{moteCapped && !moteExpanded ? `${visibleCoordination.length} / ${sortedCoordination.length}` : sortedCoordination.length}</span>
          </button>
          {!moteCollapsed && moteCapped && moteExpanded ? <button type="button" className="focus-coordination-results__more" onClick={() => setMoteExpanded(false)}>Show fewer</button> : null}
        </header>
        {!moteCollapsed || editors.editingCoordination ? <WorkbenchPresentationContext.Provider value={cardPresentation}><div className="focus-coordination-results__body" hidden={moteCollapsed}>
          <FocusRenameScope.Provider value={coordinationCards.scope}>
            <FocusContextCards list={list} replyLines={replyLines} contexts={coordinationCards.ordinary} topics={moteCardTopics} interactionTimes={interactionTimes} viewport={cardViewport} scrollRef={boardRowsRef} visible={boardActive && !moteCollapsed}
              selectedId={selectedMoteId} activeSearchKey={activeContextKey} activeSearchId={activeSearchOptionId} goalLinks={goalLinks} identities={contextIdentities} onSelect={id => openMoteContext(id)} />
          </FocusRenameScope.Provider>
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
    </div>} layoutRows={boardRowsRef} onOpenCollaboration={!mapMode && !projectLauncher && !sourceSelection && mapContext?.kind === 'agent' ? () => useAppStore.getState().openCollaborationMap({ kind: 'focus', subject: focusMapSubject(mapContext), name: mapContext.name }) : undefined} active={addressingVisible} selectedId={mapMode || projectLauncher ? null : sourceSelection?.context.id ?? shownSessionId} selected={mapMode ? undefined : selected} tabId={mapMode || projectLauncher || sourceSelection ? null : selectedTab?.id ?? null} reference={!projectLauncher && projection?.selection.length === 1 ? projection.selection[0] : undefined} onReview={() => setRequestId(shownSessionId)} onCloseWorkspace={closeWorkspace} regionOnly={regionOnly} onToggleRegion={!projectLauncher && (projection || sourceSelection) ? onToggleRegion : undefined}>
      <div className="focus-filters">
        <div className="global-board-toolbar__controls">
          {onOpenWorkface && !mapMode ? <button type="button" className="focus-workface-control" aria-pressed={workfaceScan}
            aria-label={workfaceScan ? 'Show Focus tasks' : 'Browse project workfaces'}
            title={workfaceScan ? 'Show Focus tasks' : 'Browse project workfaces'} onClick={() => setWorkfaceScan(value => !value)}>
            {workfaceScan ? <TaskScanIcon size={14} /> : <WorkfacesIcon size={14} />}<span>{workfaceScan ? 'Tasks' : 'Tabs'}</span>
          </button> : null}
          {workfaceScan ? <FocusWorkfaceControls value={workfaceFilter} onChange={changeWorkfaceFilter} searchRef={workfaceSearchRef} /> : <>
          <FocusFilters value={filters} onChange={changeFilters} onInspectChange={setInspectingFilters} visible={taskSearchVisible} onClear={clearLocalFilters}
            onHistory={() => search.startHistory()} historyAvailable={Boolean(trimmedQuery)} search={search.field} options={filterOptions} />
          {!mapMode ? <FocusReplyHistory reveal={revealFocusRecord} active={taskScanVisible && documentActive} sources={sourceFacts.contexts} /> : null}
          {!mapMode ? <FocusScanActions active={taskScanVisible} {...orderControls} refreshable={refreshable} onRefreshCards={() => setCardOrderRevision(value => value + 1)} onOpenLocation={onSelectLocation} /> : null}
          </>}
        </div>
      </div>
    </FocusToolbar>
    {workspaceVisible ? <SourceCloseFeedback active placement="focus-toolbar" /> : null}
    <FocusRelationScope creation={creation} timeline={visible && documentActive && !mapMode} creations={relations} contexts={executionRows} runtimeByHost={sourceFacts.runtimeByHost}
      selected={visible && documentActive && relationKey && filteredIds.has(relationKey) ? relationSubject ?? undefined : undefined}
      cards={boardActive && !list && !!selectedCreationKey}>
    <div ref={focusLayoutRef} className="global-focus-layout" data-addressing-map={mapMode || undefined}>
      <div className="global-board-main global-focus-main" data-agent-reveal={!mapMode && !workfaceScan && agentReveal ? true : undefined}>
      <FocusSelectionTools reveal={revealFocusRecord} confirm={confirmSelection} active={boardActive && !mapMode} selection={deriveSelection} clear={clearSelection} sources={sourceFacts.contexts}>
      {sourceFacts.readers}
      {!workfaceScan ? <FocusActiveFiltersBar value={filters} projectNames={projectNameById} onChange={changeFilters} onClearFilters={() => setAllTimelineProjects(false)} /> : null}
      {workfaceScan && visible && onOpenWorkface ? <FocusWorkfaces catalog={navigationCatalog} workspaces={config?.workspaces ?? NO_WORKFACE_WORKSPACES}
        content={originContent} filter={workfaceFilter} currentReference={currentReference} onOpen={openWorkface}
        scrollTop={workfaceScrollTop} directoryIssue={directoryIssue} onLaunch={openProjectLauncher} /> : null}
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
      {!workfaceScan ? search.panels : null}
      {mapTarget ? <div className="focus-addressing-map" hidden={!mapMode || !showingContexts}>
        <AgentCollaborationMap request={mapTarget} active={addressingVisible && mapMode && showingContexts}
          addressing={{ history: catalogue, scope: mapScope, creation, tools: mapTools, reading: mapReading,
            selected: mapContext ? focusMapSubject(mapContext) : undefined, onSelect: setMapAddress, locate: mapLocate,
            onSelectWorkface: mapExpanded ? undefined : selectMapWorkface }}
          onViewInFocus={(subject, presentationSessionId) => useAppStore.getState().revealFocusAgent(subject, presentationSessionId)}
          onOpen={openMapWorkface} />
      </div> : null}
      {executionRows.length === 0 && retainedProjects.length === 0 && coordinationContexts.length === 0 && !moteChoices ? (!mapMode && !workfaceScan && showingContexts && <div className="global-agents-empty" role="status"><ThemeObjectTeamIcon size={20} /><strong>No execution contexts yet</strong><span>Open an Agent from a Workspace to make it appear here.</span></div>) : <div className="global-board-columns" aria-label="Filtered Focus contexts" hidden={mapMode || workfaceScan || !showingContexts}>
        <FocusSavedHistory catalogue={catalogue} visible={taskScanVisible && documentActive}><div className="focus-project-board">
          <WorkbenchPresentationContext.Provider value={cardPresentation}><div className="focus-project-board__live" onClickCapture={rememberFocusCardPlacement} data-empty={!hasBoardLanes && !leadingResults || undefined}>
            {hasBoardLanes || leadingResults ? <FocusProjectLanes resourceMenus pinnedFirst={projectOrder.pinnedFirst} onLaunch={openProjectLauncher} renderDiscussion={(lane, slot) => <FocusGroupDiscussion lane={lane} contexts={filterContexts} selection={deriveSelection} origin={slot.origin} active={slot.active && visible && documentActive} container={slot.container} />} quietLanes={quietLanes} protectedLanes={protectedLanes} forceExpanded={filtering} revealedLaneIds={revealedLaneIds} leading={leadingResults} visible={visible && documentActive} origins={laneOrigins} lanes={boardLanes} boardHistory={boardHistory} revealHistory={Boolean(trimmedQuery)} onRead={readProjectHistory} selectedProjectKey={filters.projects.length === 1 ? filters.projects[0]!.id : 'all'} currentLaneId={displayedCurrentLaneId} revealRequestId={agentReveal?.pending ? agentReveal.requestId : undefined} onSelect={key => setFilters(value => ({ ...value, projects: [{ id: key, name: projectOptions.find(option => option.id === key)?.name ?? key }] }))} renderLane={laneRows} rowsRef={boardRowsRef}
              currentContextKey={currentContextKey} onOpenDelivery={openOriginalAgent}
              rowsOverlay={boardActive && (cardRelations?.edges.length || !list && selectedCreationKey && filteredIds.has(selectedCreationKey))
                ? <FocusCardRelations list={list} /> : null} /> : null}
            {filtered.length === 0 && filteredRetainedProjects.length === 0 && sortedCoordination.length === 0 ? <p className="focus-project-lanes__empty">
              <span>No contexts match these local filters.</span>
              {search.alternatives}
              {filtering ? <button type="button" className="focus-project-lanes__clear" onClick={clearLocalFilters}>Clear filters</button> : null}
            </p> : null}
          </div></WorkbenchPresentationContext.Provider>
          <FocusRetainedProjects projects={pastProjects} total={pastProjects.length} onRead={readProjectHistory} />
        </div></FocusSavedHistory>
      </div>}
      </FocusSelectionTools>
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
        ? <div ref={workspaceRef} className="focused-tab-workspace" data-focus-tab-id={selectedTab?.id} data-focus-workface-level={projection.entity.kind}
          data-focus-zone-id={projection.entity.kind === 'zone' ? projection.entity.zoneId : undefined}>
          {directoryIssue || presentation?.issue ? <ServiceWindowNotice
            disclosure={{ scope: JSON.stringify([projection.presentationId, projection.displayWorkspaceId, projection.entity, projection.selection]),
              id: 'focus-workface-directory', cause: JSON.stringify([directoryIssue, presentation?.issue]), visible: workspaceVisible }}
            title="Check this tab’s location" notice={{ kind: 'indeterminate', notice: {
              step: 'Tab location', mode: [directoryIssue, presentation?.issue].filter(Boolean).join('\n'),
              restore: 'Choose where to show this tab. This won’t reconnect or move the running Agent.'
            } }} inlineActions={presentation?.issue && projection.selection[0] ? <Button type="button"
              onClick={() => onSelectLocation ? onSelectLocation(projection.selection[0]!, 'confirm-location') : projection.onSelect(projection.selection[0]!)}>Confirm tab location</Button> : null} /> : null}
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
    <div className="focus-addressing-history" hidden={mapMode}><RecentFocusTimeline creation={creation} projectScope={timelineProjectScope} onToggleProjectScope={!filters.projects.length && timelineProject ? toggleTimelineProjects : undefined} entries={executionHistory} currentSessionId={selectedId} currentContext={currentContext} contexts={executionRows} orderSubjects={orderSubjects} lanes={timelineLanes} hierarchy={facts} onSelect={focusExecutionSession} onSelectContext={selectTimelineContext} onReveal={revealFocusRecord} historyWindowRequest={historyWindowRequest} catalogue={catalogue} visible={visible}
      sourceStatus={sourceStatus} /></div>
    </FocusRelationScope>
    {visible && requestId ? <AttentionRequestPanel sessionId={requestId} onClose={() => setRequestId(null)} onReturnFocus={() => {
      if (useAppStore.getState().mainSurface === 'agents') searchRef.current?.focus()
    }} onSessionChange={focusExecutionSession} /> : null}
  {sourceClose.dialog}
  </section></FocusListActivityContext.Provider></SpaceSourceReaders>
}

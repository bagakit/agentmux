import { Button } from '@agentmux/client-ui/components/Button'
import { isWorkbenchSurfaceDetached } from '../lib/workbench-window-registry'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { WindowReturnButton } from './SpatialWindowGrip'
import { KnowledgeSurfaceTitlebar, useKnowledgeWindowChrome } from './KnowledgeSurfaceWindow'
import { isNoteMarkdownPath } from '@agentmux/client-ui/note/note-format'
import { surveyThumbnailStyle } from '../../../shared/survey-thumbnail-layout'
import { resolveSurveyBrowsing } from '../../../shared/survey-browsing'
import * as Menu from './DropdownMenu'
import { mintObjectId } from '@agentmux/core/object-id'
import { recordNotebookChanges, retryNotebookRecoveries, useNotebookLibrary } from '../lib/notebook-library'
import { surveyExplorationName } from '../lib/survey-exploration-name'
import { spatialCatalog } from '../lib/space-agent-control'
import { sessionPresentationById } from '../lib/session-presentation'
import type { AgentMuxSpaceCatalog, AgentMuxSurveyPageReference, AgentMuxZoneFact, TopicKnowledgeSource } from '@agentmux/core/control'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { reattachSurveyBrowser, type SurveyBrowserPreparation } from '../lib/survey-browser-creation'
import { isSurveyPage, surveyCatalogScope, surveyPageOwner, type SurveyPageSelection } from '../lib/survey-page-references'
import { surveyPageReuseCandidates } from '../lib/survey-page-navigation'
import { surveyPageSite, surveyPageTitle } from '../lib/survey-page-labels'
import { useSurveyPageLabels } from '../lib/survey-tab-labels'
import { surveyPageKey, localDayStart, surveyPagesByDay, surveyPagesBySite, surveyPagesByTime, type SurveyPageGroup } from '../lib/survey-page-organization'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { surveyBrowserActivity, surveyInitialZoneSelection, surveySelectReference, surveySelectedBrowser, surveyZoneItems, type ResolvedSurveyZoneSelection } from '../lib/survey-workface'
import { workbenchProjectionSlotId, workbenchRegionProjectionSlotId, type WorkbenchProjection, type WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { workbenchSurfaces } from '../lib/workbench-tabs'
import { currentDisplayNameRevision, unplacedWorkbenchCloseTarget, useAppStore } from '../store'
import { BrowserAddressInput, type BrowserAddressInputHandle } from './BrowserAddressInput'
import { BrowserToolsPanel } from './BrowserToolsPanel'
import { SurveyZoneItem, type SurveyItemNameDraft } from './SurveyZoneItem'
import { SurveyTabColumn } from './SurveyTabColumn'
import { surveyRecentOrder, surveyPageOrderKey, surveyZoneOrderKey } from '../lib/survey-recents'
import { SurveyPageRows } from './SurveyPageRows'
import { SurveyPageTabHeader } from './SurveyPageTabHeader'
import { surveyPinnedReferences, surveyPinKey } from '../lib/survey-pins'
import type { AgentMuxSurveyPinReference } from '@agentmux/core/control'
import { surveyCompositionDestinations, type SurveyCompositionDestinationIntent } from '../lib/survey-composition-destinations'
import { surveyContentKey, type SurveyContentReference, type SurveyCompositionDropTarget, type SurveyCompositionSelectionControl } from '../lib/survey-composition-drag'
import { SurveyDeriveTools, SurveyDeriveWorkspace, useSurveyDerive } from './SurveyDeriveWorkspace'
import { SurveyBatchDialog, type SurveyBatch } from './SurveyBatchDialog'
import { batchPages, readBrowserMaterial } from '../lib/survey-batch'
import { availableSurveySources, surveyActionScope, surveyCount, useSurveySelection } from '../lib/survey-selection'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { SurveyItemList } from './SurveyItemList'
import { useSurveyListOrganization } from '../hooks/useSurveyListOrganization'
import { surveyResearchTabOrder, type SurveyResearchTabOrder } from '../lib/survey-research-tab-order'
import { moveSurveyListItem, moveSurveyListItems, samePage, withSurveyGroup } from '../lib/survey-list'
import { BrowserStartPage } from './BrowserStartPage'
import { resolveBrowserStartPage } from '../../../shared/browser-start-page'
import { SurveyPanelChoices } from './SurveyPanelChoices'
import { groupIds, regionIds } from '@agentmux/layout'
import { resolveWorkbenchZone, sameWorkbenchProjectionSelection, workbenchCatalogMembership } from '../lib/workbench-projection'
import { SelectorPresence, type SelectorPresenceAgent } from './SelectorList'
import { SurveyItemOptions, SurveyItemContextMenu, type SurveyItemOptionsProps } from './SurveyItemOptions'
import { TopicKnowledgeCapture } from './TopicKnowledgeEditor'
import { SurveyRecallCapture } from './SurveyRecallCapture'
import type { SurveyRecallCapture as RecallCaptureTarget } from '../lib/survey-recall-capture'
import { WorkspaceWorkbench } from './WorkspaceWorkbench'
import { SurveyOpeningPage } from './SurveyOpeningPage'
import type { SurveyPageOpening } from '../lib/survey-system-page'
import { WorkbenchZone } from './WorkbenchZone'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { SURVEY_SIDEBAR_DEFAULT_WIDTH, surveySidebarBounds } from '../lib/survey-sidebar-width'
import { clampSidebarResizeWidth, useSidebarResize } from '../hooks/useSidebarResize'
import { SidebarResizeHandle } from './SidebarResizeHandle'
import { isMacPlatform } from '../lib/host-platform'
import { browserShortcutAction, browserShortcutTitle } from '../lib/browser-shortcuts'
import { lastClosedPage } from '../lib/browser-reopen'
import { api } from '../lib/api'
import { useLauncherState } from '../lib/launcher-state'
import { directoryIdentity } from '../../../shared/space-addresses'
import { useWorkbenchTabsClose } from '../hooks/useWorkbenchTabsClose'
import { useBrowserProfiles, browserProfiles } from '../lib/browser-profiles'
import { surveyProfileReferences } from '../lib/survey-profile-view'
import { SurveyPageFinder } from './SurveyPageFinder'
import { SurveyProfilePicker } from './SurveyProfilePicker'
import { SurveyMoveTabsDialog } from './SurveyMoveTabsDialog'
import { SurveyCompositionResultDialog } from './SurveyCompositionResultDialog'
import { isSurveyCompositionRecovery } from '../lib/survey-composition-recovery'
import { captureSurveyCompositionSource, type SurveyCompositionSource } from '../lib/survey-tab-composition'

const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')
const ThemeObjectAgentIcon = semanticIconComponent('object.agent')
const ThemeObjectBrowserIcon = semanticIconComponent('object.browser')
const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')
const ThemeObjectNoteIcon = semanticIconComponent('object.note')
const ThemeFileTextIcon = semanticIconComponent('file.text')
const ThemeObjectLauncherIcon = semanticIconComponent('object.launcher')
const ThemeActionCreateBrowserIcon = semanticIconComponent('action.create-browser')
const ThemeActionOpenExternalIcon = semanticIconComponent('action.open-external')
const surveyGroupDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function useSurveyDay(active: boolean, owner: Document) {
  const [day, setDay] = useState(() => localDayStart(Date.now()))
  useEffect(() => {
    const view = owner.defaultView
    if (!active || !view) return
    let timer: number
    const refresh = () => {
      view.clearTimeout(timer)
      const now = Date.now()
      setDay(localDayStart(now))
      const next = new Date(now)
      next.setHours(24, 0, 0, 0)
      timer = view.setTimeout(refresh, next.getTime() - now)
    }
    refresh()
    view.addEventListener('focus', refresh)
    owner.addEventListener('visibilitychange', refresh)
    return () => {
      view.clearTimeout(timer)
      view.removeEventListener('focus', refresh)
      owner.removeEventListener('visibilitychange', refresh)
    }
  }, [active, owner])
  return day
}

const surveyGroupTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const ThemeActionCollectSourcesIcon = semanticIconComponent('action.collect-sources')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const emptyZoneTabs: ReadonlyMap<string, readonly string[]> = new Map()


export const GlobalSurveySurface = memo(function GlobalSurveySurface({ windowAction, visible = true, observeWork = visible, controlsCoverPage = false, onDeriveCoverChange, unconfirmedBrowserRegionIds, catalog, projection, selection, pageSelection = null, pageOpening, viewTargets, onSelectReference }: {
  observeWork?: boolean
  windowAction?: import('react').ReactNode
  visible?: boolean
  controlsCoverPage?: boolean
  onDeriveCoverChange?(covered: boolean): void
  unconfirmedBrowserRegionIds?: ReadonlySet<string> | undefined
  catalog: AgentMuxSpaceCatalog | null
  projection: WorkbenchProjection | null
  selection: ResolvedSurveyZoneSelection | null
  pageSelection?: SurveyPageSelection | null
  pageOpening?: SurveyPageOpening | null
  onSelectReference?: (reference: WorkbenchProjectionSelection) => void
  viewTargets?: Parameters<typeof WorkspaceWorkbench>[0]['viewTargets']
}) {
  const library = useNotebookLibrary(state => state.state)
  const notebooks = useMemo(() => Object.values(library?.notebooks ?? {}), [library])
  const pages = useMemo(() => Object.values(library?.pages ?? {}), [library])
  const config = useAppStore(state => state.config)
  const browserInput = useRef<BrowserAddressInputHandle>(null)
  const [inputHistoryNotice, setInputHistoryNotice] = useState<string | null>(null)
  const [historyRevision, setHistoryRevision] = useState(0)
  const activeWorkspaceId = useAppStore(state => state.activeWorkspaceId)
  const controlNavigation = useAppStore(state => state.workbenchNavigationInputPolicy !== null)
  const explorationNames = useAppStore(state => state.surveyExplorationNames)
  const contextOrigin = useRef<HTMLElement | null>(null)
  const [contextItem, setContextItem] = useState<AgentMuxSurveyPinReference | null>(null)
  const contextZone = contextItem?.kind === 'zone' ? catalog?.zones.find(zone => zone.zoneId === contextItem.zoneId) : undefined
  const [renamingZoneId, setRenamingZoneId] = useState<string | null>(null)
  const itemNameDraft = useRef<(SurveyItemNameDraft & { zoneId: string }) | null>(null)
  function editItemName(zone: AgentMuxZoneFact, editing: boolean) {
    if (editing) { list.setRenamingGroupId(null); itemNameDraft.current = { zoneId: zone.zoneId, value: itemTitle(zone), focusOnMount: true, selection: null, revision: { revision: currentDisplayNameRevision('zone', zone.zoneId) } }; setRenamingZoneId(zone.zoneId) }
    else { itemNameDraft.current = null; setRenamingZoneId(null) }
  }
  const list = useSurveyListOrganization()
  const contextOrganization = useRef(list.stored)
  const collected = useAppStore(state => state.surveyCollectedZones)
  const profileView = useAppStore(state => state.surveyProfileView)
  const profileViewRecovery = useAppStore(state => state.surveyProfileViewReadRecovery)
  const profiles = useBrowserProfiles(observeWork)
  const pageReferences = useAppStore(state => state.surveyPageReferences)
  const pageAddedAt = useAppStore(state => state.surveyPageAddedAt)
  const pageReadRecovery = useAppStore(state => state.surveyPageReadRecovery)
  const pinnedItems = useAppStore(state => state.pinnedItems)
  const pinReadRecovery = useAppStore(state => state.surveyPinReadRecovery)
  const pinReferences = useMemo(() => surveyPinnedReferences({ pinnedItems, surveyPinReadRecovery: pinReadRecovery }), [pinnedItems, pinReadRecovery])
  const pinnedKeys = useMemo(() => new Set(pinReferences.map(surveyPinKey)), [pinReferences])
  const setCollected = useAppStore(state => state.setSurveyZoneCollected)
  const toolsOpen = useAppStore(state => state.surveyToolsOpen)
  const setSelection = useAppStore(state => state.setSurveyZoneSelection)
  const setToolsOpen = useAppStore(state => state.setSurveyToolsOpen)
  const sidebarCollapsed = useAppStore(state => state.surveySidebarCollapsed)
  const setSidebarCollapsed = useAppStore(state => state.setSurveySidebarCollapsed)
  const sidebarWidth = useAppStore(state => state.surveySidebarWidth)
  const setSidebarWidth = useAppStore(state => state.setSurveySidebarWidth)
  const selectWorkspace = useAppStore(state => state.selectWorkspace)
  const topicsWorkspace = config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID)
  const store = useMemo(() => ({ getState: useAppStore.getState, getInitialState: useAppStore.getInitialState,
    subscribe: observeWork ? useAppStore.subscribe : () => () => {} }), [observeWork])
  const tabs = useStore(store, state => state.tabs)
  const layouts = useStore(store, state => state.layouts)
  const sessions = useStore(store, state => state.sessions)
  const resourceWorkspaces = useMemo(() => new Map(config?.workspaces.map(workspace => [workspace.id, workspace]) ?? []), [config?.workspaces])
  const membership = catalog && workbenchCatalogMembership(catalog)
  const tabsByZone = membership?.tabsByZone ?? emptyZoneTabs
  const currentZone = selection ? membership?.zonesById.get(selection.zoneId) : undefined
  const resourceWorkspaceId = currentZone?.workspaceId ?? (pageSelection
    ? surveyPageOwner(tabs, pageSelection, catalog)?.tab.workspaceId ?? null
    : !selection ? SCRATCH_WORKSPACE_ID : null)
  const workspace = resourceWorkspaceId ? resourceWorkspaces.get(resourceWorkspaceId) : undefined
  const items = useMemo(() => catalog ? surveyZoneItems(catalog, collected) : [], [catalog, collected])
  const currentPanel = selection?.active && currentZone && catalog && tabsByZone.get(currentZone.zoneId)?.includes(selection.active.tabId)
    && surveyCatalogScope(catalog).regionsById.get(selection.active.regionId)?.some(region => region.tabId === selection.active!.tabId) ? selection.active : null
  const currentBrowser = surveySelectedBrowser(tabs, selection)
  const [query, setQuery] = useState('')
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function removePageReference(page: import('@agentmux/core/control').AgentMuxSurveyPageReference) {
    const original = useAppStore.getState().surveyZoneSelection
    try {
      const report = await useAppStore.getState().setSurveyPageCollected(page, false)
      if (report.outcome === 'refused' || report.outcome === 'unknown') {
        setError(report.issues[0]?.message ?? 'The original Survey page reference is unconfirmed. Its page and selection are kept.')
        return
      }
      if (report.issues.length) setError(report.issues.map(issue => issue.message).join('\n'))
      if (useAppStore.getState().surveyZoneSelection === original && isSurveyPage(original) &&
        original.regionId === page.regionId && original.browserId === page.browserId) setSelection(null)
    } catch {
      setError('Removing this Survey reference is unconfirmed. Its original page and current selection are kept; read the original Survey list before another action.')
    }
  }
  const [reconnected, setReconnected] = useState<SurveyBrowserPreparation | null>(null)
  const [capture, setCapture] = useState<{ title: string; sources: TopicKnowledgeSource[]; noteIds: string[] } | null>(null)
  const [recallCapture, setRecallCapture] = useState<RecallCaptureTarget | null>(null)
  const [locationChoice, setLocationChoice] = useState<{ kind: 'note' | 'agent' | 'browser' | 'tab'; zoneId: string; choices: WorkbenchProjectionSelection[] } | { kind: 'close'; zoneId: string; subject: string; choices: WorkbenchProjectionSelection[] } | { kind: 'close-page'; page: SurveyPageSelection; choices: WorkbenchProjectionSelection[] } | null>(null)
  const [movingSources, setMovingSources] = useState<SurveyCompositionSource[] | null>(null)
  const [movingIntent, setMovingIntent] = useState<{ intent: SurveyCompositionDestinationIntent; requestId: string; surveyGroupId?: string | null; createSurveyGroup?: true } | null>(null)
  const defaultProfileId = profiles.profiles?.find(profile => profile.isDefault)?.id
  const finderProfileId = profileViewRecovery ? undefined : profileView.kind === 'profile' ? profileView.profileId : defaultProfileId
  const profileReferences = useMemo(() => surveyProfileReferences(profileView, pageReferences, Object.keys(collected), tabs, defaultProfileId, catalog),
    [profileView, pageReferences, collected, tabs, defaultProfileId, catalog])
  const selectionScope = finderProfileId ? 'profile:' + finderProfileId : profileViewRecovery ? 'unconfirmed' : 'default'
  const [capturedSources, setSelectedSources] = useSurveySelection<SurveyCompositionSource>(selectionScope)
  const selectingContent = capturedSources !== undefined
  const selectedSources = useMemo(() => availableSurveySources(capturedSources, profileReferences, tabs, membership?.tabsById),
    [capturedSources, profileReferences, tabs, membership])
  const pendingCompositions = useAppStore(state => state.surveyCompositionRecoveries)
  const [reviewingComposition, setReviewingComposition] = useState<string | null>(null)
  const unresolvedCompositions = pendingCompositions.filter(isSurveyCompositionRecovery)
  const reviewingOperation = unresolvedCompositions.find(operation => operation.requestId === reviewingComposition)
  const compositionBusy = useRef(false)
  const compositionDrag = useRef<{ requestId: string; reservedZoneId: string; sources: SurveyCompositionSource[]; tabOrder?: SurveyResearchTabOrder | null; researchZoneId: string | null; organization: typeof list.stored; editable: typeof list.editable } | null>(null)
  const zonesForComposition = useMemo(() => new Map(catalog?.zones.map(zone => [zone.zoneId, zone]) ?? []), [catalog])
  function captureContent(reference: SurveyContentReference): SurveyCompositionSource[] | null {
    if (!catalog) return null
    const state = useAppStore.getState()
    const inputs = reference.kind === 'research' ? (tabsByZone.get(reference.zoneId) ?? []).map(tabId => ({ kind: 'tab' as const, tabId })) : [reference]
    const sources = inputs.map(input => captureSurveyCompositionSource(state, catalog, input))
    return sources.length && sources.every(source => source !== null) ? sources : null
  }
  const [batch, setBatch] = useState<SurveyBatch | null>(null)
  const [batchNotice, setBatchNotice] = useState('')
  const [copying, setCopying] = useState(false)
  const copyGeneration = useRef(0)
  const selectionAnchor = useRef<SurveyContentReference | null>(null)
  useLayoutEffect(() => {
    selectionAnchor.current = null
    compositionDrag.current = null
    // A command or restored view can switch Profiles even with a preview open.
    setMovingSources(null)
    setMovingIntent(null)
    setBatch(null)
    setBatchNotice('')
    setCopying(false)
    return () => { copyGeneration.current += 1 }
  }, [selectionScope])
  const sourceKey = (source: SurveyCompositionSource) => source.kind === 'tab' ? JSON.stringify(['tab', source.tab.id]) : JSON.stringify(['page', source.regionId, source.browserId])
  const selectionIndex = useMemo(() => ({
    keys: new Set(selectedSources.map(sourceKey)),
    tabs: new Set(selectedSources.map(source => source.tab.id)),
    zones: new Set(selectedSources.map(source => source.zoneId))
  }), [selectedSources])
  function cancelSelection() {
    selectionAnchor.current = null
    setSelectedSources(undefined)
  }
  function selectContent(references: SurveyContentReference[], replace = false) {
    const captured = references.map(captureContent)
    if (captured.some(items => !items)) {
      setError('This original selection changed. Existing content is kept; select its current exact page or Tab again.')
      return
    }
    const sources = captured.flatMap(items => items ?? [])
    const wholeTabs = new Set(sources.flatMap(source => source.kind === 'tab' ? [source.tab.id] : []))
    const pages = new Set(sources.flatMap(source => source.kind === 'page' ? [source.regionId] : []))
    const tabs = new Set(sources.map(source => source.tab.id))
    // A range can span a saved page and the research containing its whole Tab.
    const additions = sources.filter(source => source.kind === 'tab' || !wholeTabs.has(source.tab.id))
    setSelectedSources(current => replace || !current ? additions : [...current.filter(original =>
      original.kind === 'tab' ? !tabs.has(original.tab.id) : !wholeTabs.has(original.tab.id) && !pages.has(original.regionId)), ...additions])
  }
  function selectionFor(reference: SurveyContentReference, enabled = selectingContent): SurveyCompositionSelectionControl | undefined {
    if (!enabled) return undefined
    const matches = (source: SurveyCompositionSource) => reference.kind === 'research' ? source.zoneId === reference.zoneId
      : reference.kind === 'tab' ? source.kind === 'tab' && source.tab.id === reference.tabId
        : source.kind === 'page' && source.regionId === reference.regionId && source.browserId === reference.browserId
    const members = reference.kind === 'research' ? tabsByZone.get(reference.zoneId) : undefined
    const checked = members ? members.length > 0 && members.every(tabId => selectionIndex.keys.has(surveyContentKey({ kind: 'tab', tabId })))
      : selectionIndex.keys.has(surveyContentKey(reference))
    const overlap = reference.kind === 'research' ? selectionIndex.zones.has(reference.zoneId)
      : reference.kind === 'tab' && selectionIndex.tabs.has(reference.tabId)
    return { checked, partial: !checked && overlap, toggle(value) {
      selectionAnchor.current = reference
      if (!value) setSelectedSources(current => current?.filter(source => !matches(source)))
      else selectContent([reference])
    } }
  }
  function startComposition(reference: SurveyContentReference) {
    const captured = !compositionBusy.current && captureContent(reference)
    const inSelection = captured && captured.every(source => selectionIndex.keys.has(sourceKey(source)))
    const sources = captured ? inSelection ? selectedSources : captured : null
    const tabOrder = reference.kind === 'tab' && sources?.length === 1 && sources[0]?.zoneId && catalog
      ? surveyResearchTabOrder(useAppStore.getState(), catalog, sources[0].zoneId, reference.tabId) : null
    compositionDrag.current = sources ? { sources, tabOrder, requestId: mintObjectId(), reservedZoneId: mintObjectId(),
      researchZoneId: reference.kind === 'research' && captured && sources.length === captured.length ? reference.zoneId : null,
      organization: list.stored, editable: list.editable } : null
    return sources ? `${sources.length} ${sources.every(source => source.kind === 'page') ? sources.length === 1 ? 'page' : 'pages' : sources.every(source => source.kind === 'tab') ? sources.length === 1 ? 'Tab' : 'Tabs' : 'items'}` : null
  }
  function completeResearch(sources: readonly SurveyCompositionSource[]): string | null {
    const zoneId = sources[0]?.zoneId
    if (!zoneId || !collected[zoneId] || !sources.every(source => source.kind === 'tab' && source.zoneId === zoneId)) return null
    const members = tabsByZone.get(zoneId) ?? [], sourceIds = new Set(sources.map(source => source.tab.id))
    return members.length === sourceIds.size && members.every(tabId => sourceIds.has(tabId)) ? zoneId : null
  }
  function canGroupContent(sources: readonly SurveyCompositionSource[]): boolean {
    return sources.length === 1 && sources[0]!.kind === 'tab' || completeResearch(sources) !== null
  }
  function canCompose(target: SurveyCompositionDropTarget): boolean {
    const held = compositionDrag.current
    if (!held || !catalog || !visible || controlsCoverPage) return false
    if (target.kind === 'tab-order') return held.tabOrder?.zoneId === target.zoneId
      && held.tabOrder.tabId !== target.tabId && held.tabOrder.members.includes(target.tabId)
    if (target.kind === 'independent') return held.researchZoneId === null && completeResearch(held.sources) === null
    if (target.kind === 'list-group') {
      if (held.researchZoneId === null && !canGroupContent(held.sources)) return false
      if (target.groupId !== null && !list.stored.groups.some(group => group.groupId === target.groupId)) return false
      const wholeZoneId = held.researchZoneId ?? completeResearch(held.sources)
      return !wholeZoneId || (list.stored.groups.find(group => group.zoneIds.includes(wholeZoneId))?.groupId ?? null) !== target.groupId
    }
    if (target.kind === 'research') {
      const zone = zonesForComposition.get(target.zoneId), resource = zone && resourceWorkspaces.get(zone.workspaceId)
      return Boolean(zone && resource && !held.sources.every(source => source.zoneId === target.zoneId))
    }
    const owner = surveyPageOwner(tabs, target, catalog)
    return Boolean(owner && resourceWorkspaces.get(owner.surface.workspaceId) && !held.sources.some(source =>
      source.kind === 'page' ? source.regionId === target.regionId : source.tab.id === owner.tab.id))
  }
  function dropComposition(target: SurveyCompositionDropTarget | null) {
    const held = compositionDrag.current
    if (!held || !target || !canCompose(target) || !catalog) { compositionDrag.current = null; return }
    compositionDrag.current = null
    if (target.kind === 'tab-order') {
      void useAppStore.getState().reorderSurveyResearchTab(held.tabOrder!, target.tabId).catch(cause => setError(presentError(cause)))
      return
    }
    let sources = held.sources
    const wholeZoneId = target.kind === 'list-group' ? held.researchZoneId ?? completeResearch(sources) : null
    if (target.kind === 'list-group' && wholeZoneId) {
      void list.commit(moveSurveyListItem(held.editable, wholeZoneId, target.groupId), held.organization)
      return
    }
    const surveyGroupId = target.kind === 'list-group' ? target.groupId : undefined
    const destinationIntent: SurveyCompositionDestinationIntent = target.kind === 'research' ? { kind: 'existing', zoneId: target.zoneId }
      : { kind: 'new-research', zoneId: held.reservedZoneId, ...(target.kind === 'page' ? { anchor: target } : {}) }
    if (target.kind === 'page') {
      const page = captureSurveyCompositionSource(useAppStore.getState(), catalog, target)
      if (!page) { setError('The original target page changed. Its content and this selection are kept; choose that same page again.'); return }
      sources = [...sources, page]
    }
    const destinations = surveyCompositionDestinations(useAppStore.getState(), catalog, sources, destinationIntent)
    if (destinations.length !== 1) {
      setMovingIntent({ intent: destinationIntent, requestId: held.requestId, ...(surveyGroupId === undefined ? {} : { surveyGroupId }) }); setMovingSources(sources); return
    }
    const navigation = intent.current
    compositionBusy.current = true
    void useAppStore.getState().composeSurveyTabs({ requestId: held.requestId, sources, target: destinations[0]!.target,
      ...(target.kind === 'page' ? { anchorPage: target } : {}), ...(surveyGroupId === undefined ? {} : { surveyGroupId }) }).then(result => {
      if (result.outcome === 'unknown' || result.outcome === 'partial') setReviewingComposition(result.requestId)
      else if (result.issue) setError(result.issue)
      if (result.outcome === 'moved') {
        setSelectedSources(current => current?.filter(source => !sources.includes(source)))
        if (target.kind === 'page' || target.kind === 'independent') {
          ownerDocument.defaultView?.requestAnimationFrame(() => {
            if (navigation !== intent.current) return
            const list = surfaceRef.current?.querySelector('.survey-page-list')
            const card = list?.querySelector<HTMLElement>(`[data-survey-zone-id="${result.targetZoneId}"]`)
            if (card && !card.closest('[hidden]')) card.scrollIntoView({ block: 'nearest' })
          })
        }
      }
    }).finally(() => { compositionBusy.current = false }).catch(cause => setError(presentError(cause)))
  }
  const tabClose = useWorkbenchTabsClose()
  const [toolsVisited, setToolsVisited] = useState(toolsOpen)
  const ownerDocument = useWorkbenchDocument()
  const windowChrome = useKnowledgeWindowChrome('survey')
  const nativeWindowControls = windowChrome?.nativeControls ?? (isMacPlatform() && ownerDocument === document)
  const surfaceRef = useRef<HTMLElement>(null)
  const managementRef = useRef<HTMLElement>(null)
  const sidebarId = useId()
  const resizeHandle = useRef<HTMLDivElement>(null)
  const [availableWidth, setAvailableWidth] = useState(0)
  useLayoutEffect(() => {
    const surface = surfaceRef.current
    if (!observeWork || !surface) return
    const measure = () => {
      const width = surface.getBoundingClientRect().width
      if (!width) return
      const management = toolsOpen ? managementRef.current : null
      const occupied = management && getComputedStyle(management).position !== 'absolute' ? management.getBoundingClientRect().width : 0
      setAvailableWidth(width - occupied)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(surface)
    if (managementRef.current) observer.observe(managementRef.current)
    return () => observer.disconnect()
  }, [observeWork, toolsOpen, controlsCoverPage])
  const { minWidth, maxWidth } = surveySidebarBounds(availableWidth)
  const effectiveSidebarWidth = clampSidebarResizeWidth(sidebarWidth, minWidth, maxWidth)
  const reportDraftWidth = useCallback((width: number) => {
    resizeHandle.current?.setAttribute('aria-valuenow', String(clampSidebarResizeWidth(width, minWidth, maxWidth)))
    surfaceRef.current?.style.setProperty('--survey-navigation-width', `${sidebarCollapsed ? 40 : clampSidebarResizeWidth(width, minWidth, maxWidth)}px`)
  }, [minWidth, maxWidth, sidebarCollapsed])
  const { containerRef: sidebarRef, isResizing, onResizeStart, onResizeReset } = useSidebarResize<HTMLElement>({
    isOpen: true, resizable: visible && !sidebarCollapsed, defaultWidth: SURVEY_SIDEBAR_DEFAULT_WIDTH, width: sidebarCollapsed ? 40 : sidebarWidth, setWidth: setSidebarWidth, deltaSign: 1, minWidth: sidebarCollapsed ? 40 : minWidth, maxWidth: sidebarCollapsed ? 40 : maxWidth, onDraftWidthChange: reportDraftWidth
  })
  const selectionKey = pageSelection ? JSON.stringify(pageSelection) : selection ? JSON.stringify([selection.zoneId, selection.active]) : null
  const profileViewKey = JSON.stringify(profileView)
  const intent = useRef(0)
  const failedCreation = useRef<SurveyBrowserPreparation | null>(null)
  const [itemBrowserRecoveries, setItemBrowserRecoveries] = useState<Record<string, { preparation: SurveyBrowserPreparation; message: string; pending: boolean }>>({})
  useLayoutEffect(() => () => { intent.current += 1 }, [visible, selectionKey, activeWorkspaceId, profileViewKey])
  useEffect(() => { if (toolsOpen) setToolsVisited(true) }, [toolsOpen])
  useEffect(() => {
    if (controlNavigation || pageOpening) return
    const surface = surfaceRef.current
    const document = ownerDocument
    if (!visible) { if (surface?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur(); return }
    const focused = document.activeElement
    // The picker returns focus to its trigger before changing the environment.
    // Keep that focus if the newly filtered view mounts the start page.
    if (!toolsOpen && !selection && focused && surface?.contains(focused) &&
        focused.matches('input, select, textarea, [contenteditable]:not([contenteditable="false"]), .survey-profile-picker__trigger')) return
    const findTarget = () => {
      const reference = selection?.active
      const hostId = reference && projection ? (projection.entity.kind === 'region' ? workbenchRegionProjectionSlotId : workbenchProjectionSlotId)(`${projection.presentationId}-slot`, reference) : null
      const host = hostId ? document.getElementById(hostId) : null
      const browserRegion = currentBrowser && host && surface?.contains(host) ? [...host.querySelectorAll<HTMLElement>('[data-workbench-region-id]')]
        .find(region => region.dataset.workbenchRegionId === reference?.regionId) : null
      return toolsOpen ? surface?.querySelector<HTMLElement>('[aria-label="Close browser management"]')
        : currentBrowser ? browserRegion?.querySelector<HTMLElement>(currentBrowser.url === 'about:blank' ? '[aria-label="Search or enter a web address"]' : '[aria-label="Browser address"]')
          : !selection ? surface?.querySelector<HTMLElement>('[aria-label="Search or enter a web address"]') : null
    }
    const target = findTarget()
    if (target) { target.focus(); return }
    if (!surface || (!toolsOpen && !currentBrowser && selection)) return
    // The retained portal may commit after this effect. Observe only until the input exists;
    // a newer selection, hidden surface or explicit input focus cancels this request.
    const previousFocus = document.activeElement
    const observer = new MutationObserver(() => {
      if (document.activeElement !== previousFocus && document.activeElement !== document.body) { observer.disconnect(); return }
      const mounted = findTarget()
      if (mounted) { observer.disconnect(); mounted.focus() }
    })
    observer.observe(surface, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [visible, selectionKey, toolsOpen, currentBrowser?.browserId, currentBrowser?.url === 'about:blank', controlNavigation, ownerDocument, pageOpening])

  function itemTitle(zone: AgentMuxZoneFact): string {
    return surveyExplorationName(explorationNames[zone.zoneId], (tabsByZone.get(zone.zoneId) ?? []).flatMap(id => tabs[id] ? [tabs[id]!] : []))
  }

  function activity(zone: AgentMuxZoneFact) {
    const surfaces = (tabsByZone.get(zone.zoneId) ?? []).flatMap(id => tabs[id] ? workbenchSurfaces(tabs[id]!) : [])
    const browsers = surfaces.filter(surface => surface.kind === 'browser')
    const operators = new Map<string, SelectorPresenceAgent>()
    const sessionIndex = sessionPresentationById(sessions)
    const observations = browsers.map(browser => surveyBrowserActivity(browser, Boolean(unconfirmedBrowserRegionIds?.has(browser.regionId))))
    const controls = observations.map(item => item.control)
    const labels = observations.map(({ operator, label }) => {
      if (operator && operator.id !== 'agent:unknown') {
        const candidate = sessionIndex.get(operator.id)
        const session = candidate?.kind === 'agent' ? candidate : undefined
        operators.set(operator.id, { key: operator.id, sessionId: operator.id, label: operator.name,
          providerId: session?.providerId ?? operator.providerId ?? '', executorId: session?.executorId,
          appearance: session ? config?.executors[session.executorId]?.avatar : undefined,
          state: session?.status.state })
      }
      return label
    })
    const kinds = new Set(labels)
    const agents = surfaces.filter(surface => surface.kind === 'agent').length
    const description = browsers.length === 1 && !agents ? labels[0] : `${browsers.length ? `${browsers.length} browsers` : `${surfaces.length} regions`}${agents ? ` · ${agents} agents` : ''}${browsers.length ? ` · ${kinds.size === 1 ? labels[0] : 'Mixed control'}` : ''}`
    const detail = labels.map((label, index) => `${browsers[index]!.regionId}: ${label}`).join('\n')
    const unknown = controls.includes('unknown') && (tabsByZone.get(zone.zoneId)?.length ?? 0) < 2
    const operating = controls.includes('agent')
    // Normal manual control is availability, not activity; keep its facts in Details.
    const Icon = operating && operators.size === 0 ? ThemeObjectAgentIcon : null
    const hint = [description, controls.includes('unknown') ? 'Control unknown · open affected page to check' : null, ...[...operators.values()].map(operator => operator.label)].filter(Boolean).join(' · ')
    return { summary: operators.size || Icon || unknown ? <span title={hint} aria-label={description}>
      <SelectorPresence agents={[...operators.values()]} />
      {unknown ? <span className="survey-status-label" title="Page status unconfirmed · open page to check">Unconfirmed</span> : null}
      {Icon ? <Icon size={12} aria-hidden="true" /> : null}
    </span> : null,
      description: unknown ? 'Page status unconfirmed · open page to check' : undefined,
      details: <span>{description}{detail ? `\n${detail}` : ''}</span> }
  }

  function itemGlyph(zone: AgentMuxZoneFact) {
    const surfaces = (tabsByZone.get(zone.zoneId) ?? []).flatMap(id => tabs[id] ? workbenchSurfaces(tabs[id]!) : [])
    const browsers = surfaces.filter(surface => surface.kind === 'browser')
    if (surfaces.length === 1 && browsers.length === 1 && browsers[0]!.faviconDataUrl) return <span className="survey-page-favicon" aria-hidden="true"><ThemeObjectBrowserIcon size={16} /><img key={browsers[0]!.faviconDataUrl} src={browsers[0]!.faviconDataUrl} alt="" onError={event => { event.currentTarget.hidden = true }} /></span>
    const Icon = surfaces.length && surfaces.every(surface => surface.kind === 'browser') ? ThemeObjectBrowserIcon
      : surfaces.length && surfaces.every(surface => surface.kind === 'file' && isNoteMarkdownPath(surface.path)) ? ThemeObjectNoteIcon
        : surfaces.length && surfaces.every(surface => surface.kind === 'file') ? ThemeFileTextIcon : ThemeObjectLauncherIcon
    return <Icon size={16} />
  }

  function chooseZone(zoneId: string): void {
    if (!catalog) return
    intent.current += 1
    const held = useAppStore.getState().surveyZoneSelection
    setSelection(held?.zoneId === zoneId ? held : surveyInitialZoneSelection(catalog, zoneId, layouts, tabs, activeWorkspaceId), 'visit')
    setError(null)
  }

  const [createMenuOpen, setCreateMenuOpen] = useState(false)
  useEffect(() => { if (!visible) setCreateMenuOpen(false) }, [visible])

  async function openBrowser(input = 'about:blank', newItem = false, mode?: 'private'): Promise<void> {
    if (opening) return
    if (profileViewRecovery && (newItem || !failedCreation.current)) {
      setError('Choose an environment for this new page. Default browsing and existing pages remain available.')
      return
    }
    const before = useAppStore.getState()
    if (!newItem && mode !== 'private' && !failedCreation.current) {
      const profileId = profileView.kind === 'profile' ? profileView.profileId : profiles.error ? undefined : defaultProfileId
      const existing = profileId && surveyPageReuseCandidates(before, input).find(candidate => candidate.profileId === profileId)
      if (existing) {
        intent.current += 1
        before.recordSurveyPageOpen(existing.page, 'select')
        setError(null)
        return
      }
    }
    const startedIntent = intent.current
    let original = newItem ? null : failedCreation.current
    setOpening(true); setError(null); setReconnected(null)
    // A confirmed attachment can be displayed while its position and list entry are still being saved.
    function onPrepared(value: SurveyBrowserPreparation) {
      original = value
      if (!value.createdBrowser || value.admission?.outcome === 'unknown' || startedIntent !== intent.current) return
      const current = useAppStore.getState()
      if (current.surveyZoneSelection !== before.surveyZoneSelection || current.surveyProfileView !== before.surveyProfileView ||
          current.mainSurface !== 'survey' && !isWorkbenchSurfaceDetached('survey')) return
      const browser = originalBrowser(value)
      if (browser) setSelection({ kind: 'page', regionId: browser.regionId, browserId: browser.browserId })
    }
    try {
      const preparation = await before.createSurveyBrowser({
        workspaceId: newItem ? SCRATCH_WORKSPACE_ID : original?.zone.workspaceId ?? workspace?.id ?? SCRATCH_WORKSPACE_ID,
        url: input, ...(mode === undefined ? {} : { mode }),
        ...(mode !== 'private' && profileView.kind === 'profile' ? { profileId: profileView.profileId } : {}),
        entry: 'page', preparation: original, onPrepared
      })
      const admission = preparation.admission
      failedCreation.current = admission?.issues.length ? preparation : null
      if (admission?.issues.length) setError('The page is available. ' + admission.issues.map(issue => issue.message).join(' '))
    } catch (cause) {
      if (original) failedCreation.current = original
      const issue = presentError(cause)
      if (originalBrowser(original)) setError('The page is available. ' + issue)
      else if (original?.createdBrowser) setError(issue)
      else setError('Browser could not open. ' + issue + ' Your input and original work surface are kept.')
    } finally { setOpening(false) }
  }

  function originalBrowser(preparation: SurveyBrowserPreparation | null) {
    const reference = preparation?.reference, expected = preparation?.createdBrowser
    if (!reference || !expected) return null
    const tab = useAppStore.getState().tabs[reference.tabId]
    const browser = tab?.regions[reference.regionId]
    return tab?.space?.zoneId === preparation.zone.zoneId && browser?.kind === 'browser' &&
      browser.regionId === reference.regionId && browser.browserId === expected.id &&
      browser.mode === expected.mode && browser.profileId === expected.profileId &&
      (browser.mode !== 'normal' || browser.profileId) ? browser : null
  }

  async function showOriginalPage(): Promise<void> {
    const original = failedCreation.current
    if (original && !originalBrowser(original)) {
      const before = useAppStore.getState(), started = ++intent.current
      setOpening(true)
      try { await reattachSurveyBrowser(before, original) }
      catch (cause) { if (intent.current === started) setError(presentError(cause)); return }
      finally { setOpening(false) }
      const after = useAppStore.getState()
      if (started !== intent.current || original !== failedCreation.current || before.surveyZoneSelection !== after.surveyZoneSelection ||
          before.surveyProfileView !== after.surveyProfileView || before.mainSurface !== after.mainSurface) return
      if (!original.admission) { setError(null); setReconnected(original) }
    }
    const browser = originalBrowser(original)
    if (!browser) {
      setError('The original page binding is unconfirmed. Its exact reference is kept; this action cannot select a replacement Browser.')
      return
    }
    const state = useAppStore.getState()
    intent.current += 1
    const chosen: SurveyPageSelection = { kind: 'page', regionId: browser.regionId, browserId: browser.browserId }
    // This explicit recovery changes only the view and selection. Membership
    // withdrawn by a later person action remains withdrawn.
    const save = browser.mode === 'normal' ? state.setSurveyProfileView({ kind: 'profile', profileId: browser.profileId! }) : null
    setSelection(chosen)
    const selected = useAppStore.getState().surveyZoneSelection
    if (save) void save.then(report => {
      if (useAppStore.getState().surveyZoneSelection === selected && report.reason) setError(report.reason)
    }).catch(() => {
      if (useAppStore.getState().surveyZoneSelection === selected) setError('The original page is shown. Saving its environment view is unconfirmed; retry the original preference save.')
    })
  }

  async function newBrowserTab(displayWorkspaceId: string, groupId: string): Promise<void> {
    if (pageSelection) { await openBrowser('about:blank', true); return }
    if (!currentZone || !selection) return
    const before = useAppStore.getState(), held = before.surveyZoneSelection, startedIntent = intent.current
    // A direct entity Group is presentation, not an original durable placement.
    if (!before.layouts[displayWorkspaceId]?.groups.some(group => group.id === groupId)) {
      displayWorkspaceId = currentZone.workspaceId
      groupId = before.layouts[displayWorkspaceId]?.activeGroupId ?? ''
    }
    const preparation = prepareItemTab(currentZone, { displayWorkspaceId, groupId }, true)
    if (!preparation) return
    setError(null)
    const created = await createItemBrowser(preparation)
    if (created && held && !isSurveyPage(held) && intent.current === startedIntent && useAppStore.getState().surveyZoneSelection === held) {
      setSelection(surveySelectReference(held, preparation.reference), 'visit')
    }
  }

  function itemProjection(zoneId: string) {
    const state = useAppStore.getState()
    if (!catalog) return null
    return resolveWorkbenchZone(zoneId, catalog, state.layouts, state.tabs, 'survey-workbench', [], () => {})
  }

  function itemReferences(zoneId: string) {
    const original = itemProjection(zoneId), state = useAppStore.getState()
    const members = new Set(tabsByZone.get(zoneId))
    const layout = original?.composition
    return (layout ? groupIds(layout.root).flatMap(id => layout.groups.filter(group => group.id === id)) : []).flatMap(group => group.tabOrder.filter(id => members.has(id)).flatMap(tabId => {
      const tab = state.tabs[tabId]
      return tab ? regionIds(tab.layout.root).filter(regionId => !!tab.regions[regionId]).map(regionId => ({ displayWorkspaceId: original!.displayWorkspaceId, groupId: group.id, tabId, regionId })) : []
    }))
  }

  function chooseTab(zoneId: string, tabId: string, page?: AgentMuxSurveyPageReference) {
    const state = useAppStore.getState(), tab = state.tabs[tabId]
    const regionId = page?.regionId ?? tab?.layout.activeRegionId
    if (page) {
      const browser = tab?.regions[page.regionId]
      if (browser?.kind !== 'browser' || browser.browserId !== page.browserId) {
        setError('This page changed. Find the original page again to switch to it.')
        return
      }
    }
    const reference = itemReferences(zoneId).find(reference => reference.tabId === tabId && reference.regionId === regionId)
    if (!reference || !catalog) { setError('This original Tab is still restoring. Its content and reference are kept.'); return }
    intent.current += 1
    setError(null)
    const held = state.surveyZoneSelection?.zoneId === zoneId ? state.surveyZoneSelection : surveyInitialZoneSelection(catalog, zoneId, state.layouts, state.tabs, activeWorkspaceId)
    setSelection(surveySelectReference(held, reference), 'visit')
  }

  function closeItem(zoneId: string) {
    setCollected(zoneId, false)
    if (useAppStore.getState().surveyZoneSelection?.zoneId === zoneId) setSelection(null)
  }

  function closeItemTab(zoneId: string, tabId: string, subject: string, chosen?: WorkbenchProjectionSelection) {
    const state = useAppStore.getState(), tab = state.tabs[tabId]
    // The Zone can show unplaced Tabs. Close the saved entity itself in that case.
    const choices = (catalog?.locations ?? []).filter(location => location.zoneId === zoneId && location.tabId === tabId &&
      location.regionId === tab?.layout.activeRegionId && location.workspaceId === tab?.workspaceId &&
      state.layouts[location.displayWorkspaceId]?.groups.some(group => group.id === location.groupId && group.tabOrder.includes(tabId)) &&
      groupIds(state.layouts[location.displayWorkspaceId]!.root).includes(location.groupId))
      .filter((location, index, all) => all.findIndex(other => sameWorkbenchProjectionSelection(other, location)) === index)
    const active = state.surveyZoneSelection?.zoneId === zoneId ? state.surveyZoneSelection.active : null
    const shown = active?.tabId === tabId ? projection?.selection.filter(reference => reference.tabId === tabId && reference.regionId === active.regionId) ?? [] : []
    const reference = chosen ? choices.find(choice => sameWorkbenchProjectionSelection(choice, chosen))
      : (shown.length === 1 ? choices.find(choice => sameWorkbenchProjectionSelection(choice, shown[0]!)) : undefined) ?? (choices.length === 1 ? choices[0] : undefined)
    if (!reference && !chosen && choices.length > 1) { setLocationChoice({ kind: 'close', zoneId, subject, choices }); return }
    const group = reference && state.layouts[reference.displayWorkspaceId]?.groups.find(group => group.id === reference.groupId && group.tabOrder.includes(tabId))
    if (!reference || !group) {
      if (!chosen && catalog && tabsByZone.get(zoneId)?.includes(tabId) && unplacedWorkbenchCloseTarget(state, tabId)) {
        setLocationChoice(null)
        intent.current += 1
        void tabClose.requestUnplacedTab(tabId, subject)
      } else setError('The original Tab position is unconfirmed. Its content is kept; choose its current location before closing.')
      return
    }
    setLocationChoice(null)
    intent.current += 1
    void tabClose.request({ workspaceId: reference.displayWorkspaceId, group, tabIds: [tabId], subject })
  }

  function closePage(page: SurveyPageSelection, chosen?: WorkbenchProjectionSelection) {
    const state = useAppStore.getState(), owner = surveyPageOwner(state.tabs, page, catalog)
    if (!owner || owner.surface.kind !== 'browser') { setError('The original Browser is unconfirmed. You can remove this exact Survey reference from its menu.'); return }
    const choices = (catalog?.locations ?? []).filter(location => location.tabId === owner.tab.id && location.regionId === page.regionId &&
      state.layouts[location.displayWorkspaceId]?.groups.some(group => group.id === location.groupId && group.tabOrder.includes(owner.tab.id)) &&
      groupIds(state.layouts[location.displayWorkspaceId]!.root).includes(location.groupId))
      .filter((location, index, all) => all.findIndex(other => sameWorkbenchProjectionSelection(other, location)) === index)
    const shown = pageSelection?.regionId === page.regionId && pageSelection.browserId === page.browserId ? projection?.selection : undefined
    const reference = chosen ? choices.find(choice => sameWorkbenchProjectionSelection(choice, chosen))
      : shown?.length === 1 ? choices.find(choice => sameWorkbenchProjectionSelection(choice, shown[0]!)) : choices.length === 1 ? choices[0] : undefined
    if (!reference && !chosen && choices.length > 1) { setLocationChoice({ kind: 'close-page', page, choices }); return }
    const group = reference && state.layouts[reference.displayWorkspaceId]?.groups.find(group => group.id === reference.groupId && group.tabOrder.includes(owner.tab.id))
    if (!reference || !group) { setError('The original page location is unconfirmed. Its content and exact reference are kept; choose its current location.'); return }
    setLocationChoice(null)
    if (workbenchSurfaces(owner.tab).length > 1) {
      state.requestCloseRegion(reference.displayWorkspaceId, owner.tab.id, page.regionId, reference.groupId)
      return
    }
    void tabClose.request({ workspaceId: reference.displayWorkspaceId, group, tabIds: [owner.tab.id], subject: owner.surface.title || 'Page' })
  }

  function newItemNote(zoneId: string, chosen?: WorkbenchProjectionSelection) {
    const state = useAppStore.getState()
    const candidates = itemReferences(zoneId).filter(reference => state.tabs[reference.tabId]?.regions[reference.regionId]?.kind === 'browser')
    const active = selection?.zoneId === zoneId ? selection.active : null
    const exact = chosen ?? active
    const confirmed = exact ? candidates.find(reference => reference.displayWorkspaceId === exact.displayWorkspaceId && reference.groupId === exact.groupId && reference.tabId === exact.tabId && reference.regionId === exact.regionId) : undefined
    const reference = confirmed ?? (!chosen && candidates.length === 1 ? candidates[0] : undefined)
    if (!reference && !chosen && candidates.length > 1) { setLocationChoice({ kind: 'note', zoneId, choices: candidates }); return }
    const browser = reference ? state.tabs[reference.tabId]?.regions[reference.regionId] : null
    if (!reference || browser?.kind !== 'browser') {
      // An active Agent/File is not a Browser source; offer the original Browser choices instead.
      if (!chosen && candidates.length) { setLocationChoice({ kind: 'note', zoneId, choices: candidates }); return }
      setError('This item’s original browser source is not confirmed. Its work surface is kept; open the original page and retry.'); return
    }
    setLocationChoice(null)
    setRecallCapture({ draftId: `survey-new-note:${zoneId}:${browser.browserId}:${encodeURIComponent(browser.url)}`,
      source: { sourceId: mintObjectId(), url: browser.url, title: browser.title || itemTitle(catalog!.zones.find(zone => zone.zoneId === zoneId)!), recordedAt: Date.now(),
        position: { zoneId, tabId: reference.tabId, regionId: reference.regionId } } })
  }

  async function createItemBrowser(preparation: SurveyBrowserPreparation) {
    // Each independent creation retains its own recovery; another success cannot clear it.
    const key = JSON.stringify([preparation.zone.zoneId, preparation.reference?.tabId, preparation.reference?.regionId])
    let original = preparation
    setItemBrowserRecoveries(previous => previous[key] ? { ...previous, [key]: { ...previous[key]!, pending: true } } : previous)
    try {
      await useAppStore.getState().createSurveyBrowser({ workspaceId: preparation.zone.workspaceId, url: 'about:blank', preparation,
        onPrepared(value) { original = value } })
      setItemBrowserRecoveries(previous => { const { [key]: _recovered, ...remaining } = previous; return remaining })
      return true
    } catch (cause) {
      setItemBrowserRecoveries(previous => ({ ...previous, [key]: { preparation: original, pending: false,
        message: `Browser could not open: ${presentError(cause)}. The original page and existing content are kept.` } }))
      return false
    }
  }

  function prepareItemTab(zone: AgentMuxZoneFact, target: Pick<WorkbenchProjectionSelection, 'displayWorkspaceId' | 'groupId'>, needsEnvironment = false) {
    if (needsEnvironment && profileViewRecovery) { setError('Choose an environment for this new page. Existing research and pages are kept.'); return null }
    const id = useAppStore.getState().openLauncher({ workspaceId: zone.workspaceId, displayWorkspaceId: target.displayWorkspaceId,
      tabGroupId: target.groupId, zoneId: zone.zoneId, reveal: false })
    const tab = id ? useAppStore.getState().tabs[id] : null
    if (!tab) { setError('The original display location is still restoring. Existing content is kept.'); return null }
    return { zone, mode: 'normal' as const, url: 'about:blank', entry: 'research' as const, membership: useAppStore.getState().surveyPageReferences,
      ...(profileView.kind === 'profile' ? { profileId: profileView.profileId } : {}),
      reference: { ...target, tabId: tab.id, regionId: tab.layout.activeRegionId }, surface: tab.regions[tab.layout.activeRegionId]! }
  }

  async function newItemTab(zoneId: string, kind: 'agent' | 'browser' | 'tab', chosen?: WorkbenchProjectionSelection) {
    const before = useAppStore.getState(), zone = catalog?.zones.find(zone => zone.zoneId === zoneId)
    const candidates = itemReferences(zoneId).filter(reference => before.layouts[reference.displayWorkspaceId]?.groups.some(group => group.id === reference.groupId && group.tabOrder.includes(reference.tabId)))
    const groups = new Set(candidates.map(reference => JSON.stringify([reference.displayWorkspaceId, reference.groupId])))
    const active = selection?.zoneId === zoneId ? selection.active : null
    const exact = chosen ?? active
    const confirmed = exact ? candidates.find(reference => reference.displayWorkspaceId === exact.displayWorkspaceId && reference.groupId === exact.groupId && reference.tabId === exact.tabId && reference.regionId === exact.regionId) : undefined
    const reference = confirmed ?? (!chosen && groups.size === 1 ? candidates[0] : undefined)
    if (!reference && !chosen && candidates.length) { setLocationChoice({ kind, zoneId, choices: candidates }); return }
    const layout = zone ? before.layouts[zone.workspaceId] : undefined
    const emptyTarget = !chosen && !candidates.length && zone && layout?.groups.some(group => group.id === layout.activeGroupId && groupIds(layout.root).includes(group.id))
      ? { displayWorkspaceId: zone.workspaceId, groupId: layout.activeGroupId } : undefined
    const target = reference ?? emptyTarget
    if (!zone || !target) { setError('This item’s original display location is not confirmed. Its content is kept; restore that item and retry.'); return }
    const preparation = prepareItemTab(zone, target, kind === 'browser')
    if (!preparation) return
    setLocationChoice(null)
    if (kind === 'agent') useLauncherState.getState().setSection(zone.workspaceId, 'agents', 'expanded')
    intent.current += 1
    setError(null)
    setSelection(surveySelectReference(surveyInitialZoneSelection(catalog!, zoneId, before.layouts, before.tabs, target.displayWorkspaceId), preparation.reference), 'visit')
    if (kind === 'browser') await createItemBrowser(preparation)
  }

  const newItemAgent = (zoneId: string, chosen?: WorkbenchProjectionSelection) => { void newItemTab(zoneId, 'agent', chosen) }

  function saveToTopic(zone: AgentMuxZoneFact | undefined, scope: 'research' | 'panel'): void {
    const targetPanel = selection?.zoneId === zone?.zoneId ? currentPanel : null
    if (!zone || !collected[zone.zoneId] || (scope === 'panel' && !targetPanel)) return
    const panel = targetPanel ? tabs[targetPanel.tabId]?.regions[targetPanel.regionId] : null
    // Capture original durable references once; later navigation cannot retarget this draft.
    setCapture({ title: `${scope === 'panel' ? 'Current panel' : 'Research'}: ${itemTitle(zone)}`,
      sources: [{ kind: 'survey', zoneId: zone.zoneId,
        ...(scope === 'panel' && targetPanel ? { tabId: targetPanel.tabId, regionId: targetPanel.regionId } : {}) },
        ...[...new Set((scope === 'panel' ? panel?.kind === 'browser' ? [panel] : []
          : (tabsByZone.get(zone.zoneId) ?? []).flatMap(tabId => workbenchSurfaces(tabs[tabId]!).filter(surface => surface.kind === 'browser')))
          .filter(surface => surface.url !== 'about:blank').map(surface => surface.url))].map(url => ({ kind: 'url' as const, url }))],
      noteIds: pages.filter(page => page.workface?.zoneId === zone.zoneId && (scope !== 'panel' || panel?.kind === 'file' && page.resource.workspaceId === panel.workspaceId && page.resource.path === panel.path)).map(page => page.noteId) })
  }

  function saveToRecall(): void {
    if (!currentBrowser || currentBrowser.url === 'about:blank' || !currentZone || !currentPanel) return
    setRecallCapture({ draftId: `survey-recall:${currentBrowser.browserId}:${encodeURIComponent(currentBrowser.url)}`,
      source: { sourceId: mintObjectId(), url: currentBrowser.url, title: currentBrowser.title ?? null, recordedAt: Date.now(),
        position: { zoneId: currentZone.zoneId, tabId: currentPanel.tabId, regionId: currentPanel.regionId } } })
  }

  function pinOptions(reference: AgentMuxSurveyPinReference) {
    const pinned = pinnedKeys.has(surveyPinKey(reference))
    return { pinned, onPinChange(value: boolean) {
      const requestId = mintObjectId()
      void useAppStore.getState().executeControl({ schemaVersion: 5, requestId, operation: 'space.survey-list',
        pin: { reference, pinned: value, expectedPinned: pinned } }).then(result => {
        if (result.operation !== 'space.survey-list') { setError('The original pin operation returned another result. Its item and current preferences are kept.'); return }
        if (result.issues.length) setError(`[${requestId}] ${result.issues.map(issue => issue.message + ' ' + issue.recovery).join(' ')}`)
      }).catch(cause => setError(`[${requestId}] ${presentError(cause)}`))
    } }
  }

  function itemOptionsFor(zone: AgentMuxZoneFact | undefined, activityDetails = zone ? activity(zone).details : null): SurveyItemOptionsProps {
    const bindings = zone ? catalog?.bindings.filter(binding => binding.zoneId === zone.zoneId) ?? [] : []
    const members = zone ? tabsByZone.get(zone.zoneId) ?? [] : []
    const moveTabId = zone?.zoneId === selection?.zoneId ? selection?.active?.tabId : members.length === 1 ? members[0] : undefined
    return {
      onSelectContent: () => { if (sidebarCollapsed) setSidebarCollapsed(false); if (!selectingContent) setSelectedSources([]) },
      visible: visible && !controlsCoverPage, title: zone ? itemTitle(zone) : selection ? 'Retained exploration' : 'New exploration',
      zone: zone ?? null, workspace: zone ? resourceWorkspaces.get(zone.workspaceId) ?? null : null,
      collected: !!zone && collected[zone.zoneId] === true,
      ...(zone && collected[zone.zoneId] ? pinOptions({ kind: 'zone', zoneId: zone.zoneId }) : {}),
      ...(zone && collected[zone.zoneId] ? { grouping: list.groupingFor(zone.zoneId) } : {}),
      relatedSpaces: zone && catalog ? bindings.flatMap(binding => catalog.spaces.filter(space => space.spaceId === binding.spaceId)) : null,
      relatedSpacesUnconfirmed: bindings.some(binding => !catalog?.spaces.some(space => space.spaceId === binding.spaceId && !space.issue)),
      activityDetails,
      currentPanelAvailable: zone?.zoneId === selection?.zoneId && Boolean(currentPanel),
      ...(moveTabId && catalog ? { onMoveTab: () => {
        const source = captureSurveyCompositionSource(useAppStore.getState(), catalog, { kind: 'tab', tabId: moveTabId })
        if (source) setMovingSources([source])
        else setError('This original Tab changed. Its content is kept; choose the current Tab before moving it.')
      } } : {}),
      onSaveToTopic: scope => saveToTopic(zone, scope),
      onCollectedChange: value => { if (zone && !setCollected(zone.zoneId, value)) setError('The original Zone resource is unconfirmed. Its content and selection are kept.') },
      onOpenWorkspace: workspaceId => { intent.current += 1; void selectWorkspace(workspaceId) },
      ...(zone ? {
        onRename: () => { setSidebarCollapsed(false); editItemName(zone, true) },
        onClose: () => closeItem(zone.zoneId),
        onNewNote: () => newItemNote(zone.zoneId), onNewAgent: () => newItemAgent(zone.zoneId),
        onNewBrowser: () => { void newItemTab(zone.zoneId, 'browser') }, onNewTab: () => { void newItemTab(zone.zoneId, 'tab') }
      } : {})
    }
  }
  const options = <SurveyItemOptions key={String(sidebarCollapsed)} {...itemOptionsFor(currentZone)} onManageBrowsers={() => setToolsOpen(!toolsOpen)} />
  const displayedItems = new Map(items.filter(zone => !((notebooks.some(book => book.workface?.zoneId === zone.zoneId) || pages.some(page => page.workface?.zoneId === zone.zoneId)) &&
            (tabsByZone.get(zone.zoneId) ?? []).length > 0 && (tabsByZone.get(zone.zoneId) ?? []).every(tabId => !!tabs[tabId] && workbenchSurfaces(tabs[tabId]!).every(surface => surface.kind === 'file' && pages.some(member => member.resource.workspaceId === surface.workspaceId && member.resource.path === surface.path))))).map(zone => [zone.zoneId, zone]))
  const canReopen = useAppStore(state => Boolean(finderProfileId &&
    lastClosedPage(state.closedBrowserPages, { survey: true, profileId: finderProfileId })))
  useEffect(() => {
    if (!visible || controlsCoverPage || !canReopen || !finderProfileId) return
    const reopen = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || browserShortcutAction(event, isMacPlatform()) !== 'reopen') return
      if (event.target !== ownerDocument.body && !surfaceRef.current?.contains(event.target as Node)) return
      event.preventDefault()
      void useAppStore.getState().reopenClosedBrowser({ survey: true, profileId: finderProfileId })
    }
    ownerDocument.addEventListener('keydown', reopen)
    return () => ownerDocument.removeEventListener('keydown', reopen)
  }, [canReopen, finderProfileId, visible, controlsCoverPage, ownerDocument])
  const pageBrowsers = useMemo(() => new Map(profileReferences.pages.map(page =>
    [page, surveyPageOwner(tabs, page, catalog)?.surface] as const)), [profileReferences, tabs, catalog])
  const { pageHints, tabHints, finderHints } = useSurveyPageLabels(profileReferences, pageBrowsers, tabsByZone, tabs)
  const derive = useSurveyDerive(selectionScope, profiles.profiles?.find(profile => profile.id === finderProfileId)?.label ??
    (profileViewRecovery ? 'Unconfirmed environment' : profileView.kind === 'default' ? 'Default environment' : 'Unavailable environment'), pageHints, __AGENTMUX_WEB_PREVIEW__ ? undefined : finderProfileId, visible)
  const currentPageOwner = pageSelection && !pageReferences.some(page => page.regionId === pageSelection.regionId && page.browserId === pageSelection.browserId)
    ? surveyPageOwner(tabs, pageSelection, catalog) : null
  const pageHeaderOwner = pageSelection ? currentPageOwner ?? surveyPageOwner(tabs, pageSelection, catalog) : null
  const currentPageZoneId = currentPageOwner ? catalog?.tabs.find(tab => tab.tabId === currentPageOwner.tab.id)?.zoneId : null
  const itemTitles = new Map([...Object.keys(collected).filter(zoneId => !membership?.zonesById.has(zoneId)).map(zoneId => [zoneId, 'Retained exploration'] as const), ...[...displayedItems.values()].map(zone => [zone.zoneId, itemTitle(zone)] as const)].filter(([zoneId]) => profileReferences.zoneIds.has(zoneId)))
  const selectedZoneId = selection?.zoneId ?? currentPageZoneId ?? undefined
  const selectionListed = selectedZoneId ? itemTitles.has(selectedZoneId)
    : pageSelection && profileReferences.pages.some(page => samePage(pageSelection, page))
  const pinnedZoneIds = pinReferences.flatMap(reference => reference.kind === 'zone' && itemTitles.has(reference.zoneId) ? [reference.zoneId] : [])
  const pinnedPages = profileReferences.pages.filter(page => pinnedKeys.has(surveyPinKey({ kind: 'page', ...page })))
  const ordinaryPages = useShallow((pages: typeof profileReferences.pages) =>
    pages.filter(page => !pinnedKeys.has(surveyPinKey({ kind: 'page', ...page }))))(profileReferences.pages)
  const { pageGrouping, groupGapMinutes } = resolveSurveyBrowsing(config?.browser.surveyBrowsing)
  const recents = useAppStore(state => state.surveyRecents)
  const recentOrder = useMemo(() => recents.grouped ? null : surveyRecentOrder({ surveyRecents: recents, surveyOrganization: list.stored,
    surveyCollectedZones: collected, surveyPageReferences: pageReferences, surveyPageAddedAt: pageAddedAt }),
    [recents, list.stored, collected, pageReferences, pageAddedAt])
  const day = useSurveyDay(visible && recents.grouped && (pageGrouping === 'day' || pageGrouping === 'time'), ownerDocument)
  const sections = useMemo(() => {
    if (!recents.grouped) return null
    if (pageGrouping === 'day') return surveyPagesByDay(ordinaryPages, pageAddedAt, day)
    if (pageGrouping === 'time') return surveyPagesByTime(ordinaryPages, pageAddedAt, groupGapMinutes, day)
    return null
  }, [recents.grouped, pageGrouping, ordinaryPages, pageAddedAt, groupGapMinutes, day])
  const automaticGroups = useMemo(() => {
    if (!recents.grouped) return null
    if (sections) return sections.older
    if (pageGrouping === 'none') return null
    return surveyPagesBySite(ordinaryPages, page => {
      const browser = pageBrowsers.get(page)
      return browser ? surveyPageSite(browser) : undefined
    })
  }, [recents.grouped, sections, pageGrouping, ordinaryPages, pageBrowsers])
  function contentMembers() {
    const members = new Map<string, SurveyContentReference>()
    const add = (member: SurveyContentReference) => members.set(surveyContentKey(member), member)
    for (const page of profileReferences.pages) add({ kind: 'page', ...page })
    for (const zoneId of itemTitles.keys()) {
      add({ kind: 'research', zoneId })
      for (const tabId of tabsByZone.get(zoneId) ?? []) add({ kind: 'tab', tabId })
    }
    return members
  }
  function activateContent(event: React.MouseEvent, reference: SurveyContentReference, navigate: () => void) {
    const additive = event.metaKey || event.ctrlKey
    if (!selectingContent && !additive && !event.shiftKey) {
      selectionAnchor.current = reference
      navigate()
      return
    }
    changeContentSelection(event, reference)
  }
  function changeContentSelection(event: React.MouseEvent | React.KeyboardEvent, reference: SurveyContentReference,
    knownMembers?: Map<string, SurveyContentReference>) {
    const additive = event.metaKey || event.ctrlKey
    if (sidebarCollapsed) setSidebarCollapsed(false)
    if (!selectingContent) setSelectedSources([])
    const anchor = selectionAnchor.current
    if (event.shiftKey && anchor) {
      // Read the rendered order only on a range gesture. Captures still use the original typed sources.
      const members = knownMembers ?? contentMembers()
      const order = [...event.currentTarget.closest('.survey-page-list')!.querySelectorAll<HTMLElement>('[data-survey-content-key]')].flatMap(node => {
        const item = members.get(node.dataset.surveyContentKey!)
        if (!item || node.closest('[hidden],[inert]')) return []
        return (item.kind === 'tab') === (reference.kind === 'tab') ? [item] : []
      })
      const from = order.indexOf(members.get(surveyContentKey(anchor))!), to = order.indexOf(members.get(surveyContentKey(reference))!)
      if (from >= 0 && to >= 0) {
        selectContent(order.slice(Math.min(from, to), Math.max(from, to) + 1), !additive)
        return
      }
    }
    const control = selectionFor(reference, true)!
    control.toggle(!control.checked)
  }
  function pageOptionsFor(page: SurveyPageSelection): SurveyItemOptionsProps {
    const browser = surveyPageOwner(tabs, page, catalog)?.surface
    const hint = pageHints.get(surveyPageKey(page))?.label
    return { ...itemOptionsFor(undefined, browser ? <span>{browser.url}</span> : <span>Original Browser unconfirmed; its exact reference is retained.</span>),
      ...pinOptions(page), page, title: [surveyPageTitle(browser), hint].filter(Boolean).join(' · '), workspace: browser ? resourceWorkspaces.get(browser.workspaceId) ?? null : null,
      onMovePage: () => {
        const source = catalog && captureSurveyCompositionSource(useAppStore.getState(), catalog, page)
        if (source) setMovingSources([source])
        else setError('The original page changed. Its reference is kept; inspect that same Browser before moving it.')
      },
      onClosePage: browser ? () => closePage(page) : undefined,
      onRemovePageReference: () => void removePageReference(page) }
  }
  const pageItems = (references: typeof profileReferences.pages, reorderable = false,
    mixed?: (rows: ReadonlyMap<string, React.ReactNode>) => React.ReactNode) => references.length || mixed ? <SurveyPageRows
    mixed={mixed} pages={references} reorderable={reorderable} visible={visible && !controlsCoverPage} enabled={observeWork && !controlsCoverPage}
    state={page => {
      const reference = { kind: 'page' as const, ...page }
      const hint = pageHints.get(surveyPageKey(page))
      return { browser: pageBrowsers.get(page) ?? null, hint: hint?.label, ordinal: hint?.ordinal,
        regionUnconfirmed: Boolean(unconfirmedBrowserRegionIds?.has(page.regionId)),
        selected: !pageOpening && !!pageSelection && samePage(pageSelection, page), pinned: pinnedKeys.has(surveyPinKey(reference)), selection: selectionFor(reference) }
    }}
    options={page => pageOptionsFor({ kind: 'page', ...page })}
    commands={{
      select: (page, event) => activateContent(event, { kind: 'page', ...page }, () => setSelection({ kind: 'page', ...page }, 'visit')),
      close: page => closePage({ kind: 'page', ...page }),
      context: (page, button) => { contextOrigin.current = button; setContextItem({ kind: 'page', ...page }) }
    }} /> : null
  const groupRows = (group: SurveyPageGroup) => {
    const title = group.id === 'today' ? 'Today' : group.site ?? (group.start !== undefined
      ? (pageGrouping === 'day' ? surveyGroupDay : surveyGroupTime).format(group.start)
      : pageGrouping === 'site' ? 'Other webpages' : 'Earlier webpages')
    return <section key={group.id} className="survey-automatic-page-group" aria-label={title}>
      {!sidebarCollapsed && <h3 className="survey-pinned-heading" title={title}>{title}</h3>}
      {pageItems(group.pages, true)}
    </section>
  }
  const todayPages = sections?.current.map(groupRows)
  const ordinaryPageRows = recentOrder ? null : automaticGroups === null ? pageItems(ordinaryPages, true) : automaticGroups.map(groupRows)
  const reportBatch = (message: string) => setError(previous => previous ? previous + '\n' + message : message)
  async function copyPages(sources: SurveyCompositionSource[], summaries: boolean) {
    const generation = copyGeneration.current
    setCopying(true); setBatchNotice(''); setError(null)
    try {
      const { material, issues } = await readBrowserMaterial(batchPages(sources), summaries, () => generation === copyGeneration.current)
      // Do not overwrite the next environment's clipboard with a late summary.
      if (generation !== copyGeneration.current) return
      if (issues.length) reportBatch(issues.join('\n'))
      if (!material.length) return
      const text = material.map(item => summaries ? [item.title, item.url, item.excerpt].join('\n') : item.url).join(summaries ? '\n\n' : '\n')
      if (await copyTextToClipboard(text, cause => reportBatch(presentError(cause))) && generation === copyGeneration.current)
        setBatchNotice('Copied ' + material.length + (summaries ? material.length === 1 ? ' page summary' : ' page summaries' : material.length === 1 ? ' link' : ' links'))
    } finally { if (generation === copyGeneration.current) setCopying(false) }
  }
  function batchMenu(sources: SurveyCompositionSource[], clear: () => void, unavailable: number, groups = false) {
    const { pages, contents, close } = surveyActionScope(sources)
    const web = surveyCount(pages, 'page')
    const label = (action: string, scope: string) => <><span>{action}</span><small className="survey-batch-scope">{scope}</small></>
    const members = new Map<string, SurveyCompositionSource[]>()
    for (const source of sources) {
      if (!source.zoneId) continue
      const group = members.get(source.zoneId) ?? []
      group.push(source); members.set(source.zoneId, group)
    }
    const whole = members.size > 0 && sources.every(source => source.zoneId) && [...members.values()].every(items => completeResearch(items))
    const grouping = whole ? surveyCount(members.size, 'research item') : contents
    const grouped = whole && list.stored.groups.some(group => group.zoneIds.some(id => members.has(id)))
    async function organize(groupId: string | null, create = false) {
      if (!whole) {
        if (!create && canGroupContent(sources)) {
          compositionDrag.current = { sources, researchZoneId: null, requestId: mintObjectId(), reservedZoneId: mintObjectId(), organization: list.stored, editable: list.editable }
          dropComposition({ kind: 'list-group', groupId })
        } else {
          setMovingIntent({ intent: { kind: 'new-research', zoneId: mintObjectId() }, requestId: mintObjectId(), surveyGroupId: groupId, ...(create ? { createSurveyGroup: true } : {}) })
          setMovingSources(sources)
        }
        return
      }
      const base = create && groupId ? withSurveyGroup(list.editable, groupId) : list.editable
      const result = await list.commit(moveSurveyListItems(base, [...members.keys()], groupId), list.stored)
      if (!result || result.issues.length) return
      clear()
      if (create) list.setRenamingGroupId(groupId)
    }
    function open(kind: SurveyBatch['kind']) {
      setBatchNotice(''); setError(null); setBatch({ kind, sources })
    }
    return <Menu.Root modal={false} key={selectionScope}>
      <Menu.Trigger asChild><button type="button" disabled={(!sources.length && !unavailable) || copying || tabClose.active || !!batch}
        aria-label={groups ? 'Actions for selected groups' : 'Actions for selected content'}>{copying ? 'Copying…' : 'Actions'}</button></Menu.Trigger>
      <Menu.Portal><Menu.Content className="tab-context-menu" align="start" sideOffset={4}>
        {unavailable > 0 && <Menu.Label className="survey-topic-menu__notice" role="status">
          {surveyCount(unavailable, groups ? 'research item' : 'item')} unavailable · Check the original selection.
        </Menu.Label>}
        {sources.length > 0 && <>
          {groups && whole && <Menu.Label className="survey-topic-menu__notice">
            {unavailable ? 'Available in selected groups' : 'Selected groups'} · {grouping} · {contents}
          </Menu.Label>}
          <Menu.Item className="tab-context-menu__item" disabled={!pages} onSelect={() => void copyPages(sources, false)}>{label('Copy links', web)}</Menu.Item>
          <Menu.Item className="tab-context-menu__item" disabled={!pages} onSelect={() => void copyPages(sources, true)}>{label('Copy page summaries', web)}</Menu.Item>
          <Menu.Item className="tab-context-menu__item" disabled={!pages} onSelect={() => { showDerive(); derive.start(sources) }}>{label('Derive with Agent…', web)}</Menu.Item>
          <Menu.Label className="tab-context-menu__heading">{groups ? 'Move or combine group contents' : 'Move or combine content'}</Menu.Label>
          <Menu.Item className="tab-context-menu__item" onSelect={() => { setMovingIntent(null); setMovingSources(sources) }}>{label('Move selected to research…', contents)}</Menu.Item>
          <Menu.Item className="tab-context-menu__item" onSelect={() => { setMovingIntent({ intent: { kind: 'new-research', zoneId: mintObjectId() }, requestId: mintObjectId() }); setMovingSources(sources) }}>{label('New research from selected…', contents)}</Menu.Item>
          {sources.some(source => source.zoneId && collected[source.zoneId] && (source.kind === 'page' || (tabsByZone.get(source.zoneId)?.length ?? 0) > 1))
            ? <Menu.Item className="tab-context-menu__item" onSelect={() => open('detach')}>{label('Move out of research…', contents)}</Menu.Item> : null}
          <Menu.Label className="tab-context-menu__heading">{!whole ? 'Group as one research item' : groups ? 'Regroup items with their tabs' : 'Keep research items separate'}</Menu.Label>
          <Menu.Item className="tab-context-menu__item" onSelect={() => void organize(mintObjectId(), true)}>{label(whole ? 'New list group' : 'New list group…', grouping)}</Menu.Item>
          <Menu.Sub><Menu.SubTrigger className="tab-context-menu__item">{label('Move selected to list group', grouping)}</Menu.SubTrigger>
            <Menu.SubContent className="tab-context-menu">{[{ groupId: null, name: 'Ungrouped' }, ...list.stored.groups].map(group =>
              <Menu.Item key={JSON.stringify(['survey-list-group', group.groupId])} className="tab-context-menu__item" onSelect={() => void organize(group.groupId)}>{group.name || 'Unnamed group'}</Menu.Item>)}</Menu.SubContent>
          </Menu.Sub>
          {grouped ? <Menu.Item className="tab-context-menu__item" onSelect={() => void organize(null)}>{label('Remove from group', grouping)}</Menu.Item> : null}
          <Menu.Separator className="tab-context-menu__separator" />
          <Menu.Item className="tab-context-menu__item" disabled={!pages} onSelect={() => open('bookmark')}>{label('Bookmark and close…', web)}</Menu.Item>
          <Menu.Item className="tab-context-menu__item" onSelect={() => open('close')}>{label('Close selected…', close)}</Menu.Item>
        </>}
      </Menu.Content></Menu.Portal>
    </Menu.Root>
  }
  function showDerive() {
    if (toolsOpen) setToolsOpen(false)
    setBatchNotice('')
  }
  function deriveSources(zoneIds: string[]) {
    const sets = zoneIds.map(zoneId => captureContent({ kind: 'research', zoneId }))
    return sets.length ? sets.every(Boolean) ? sets.flatMap(set => set ?? []) : [] : selectedSources
  }
  function deriveKey(key: 'd' | 't', zoneIds: string[]) {
    if (key === 't') {
      if (!derive.local.length && !derive.history.failed) return false
      showDerive()
      derive.findTasks()
    } else {
      const sources = deriveSources(zoneIds)
      if (!batchPages(sources).length) return false
      showDerive()
      derive.start(sources, true)
    }
    return true
  }
  const selectionControls = selectingContent ? <div className="survey-composition-toolbar" role="group" aria-label="Select content to combine">
    <span role="status">{selectedSources.length} selected</span>{batchMenu(selectedSources, cancelSelection, capturedSources.length - selectedSources.length)}
    <button type="button" aria-label="Cancel content selection" onClick={cancelSelection}>Cancel</button>
  </div> : null

  // On narrow surfaces give the panel the page slot. A CSS overlay alone
  // cannot hide a native Browser. Keep the original workbench mounted.
  const showPanel = visible && !toolsOpen && !controlsCoverPage
  const panelOnly = derive.open && showPanel && availableWidth > 0 &&
    availableWidth - (sidebarCollapsed ? 40 : effectiveSidebarWidth) < 660
  useLayoutEffect(() => {
    if (!panelOnly || !onDeriveCoverChange) return
    onDeriveCoverChange(true)
    return () => onDeriveCoverChange(false)
  }, [panelOnly, onDeriveCoverChange])
  const pageVisible = visible && !controlsCoverPage && !panelOnly
  function showSource(page: AgentMuxSurveyPageReference) {
    if (profileReferences.pages.some(original => samePage(original, page))) {
      setError(null)
      setSelection({ kind: 'page', ...page }, 'visit')
    } else {
      const tab = surveyPageOwner(useAppStore.getState().tabs, page, catalog)?.tab
      const zone = tab && membership?.tabsById.get(tab.id)?.zoneId
      if (!tab || !zone || !profileReferences.zoneIds.has(zone)) {
        setError('This source is no longer in this Survey environment. Its reviewed material is kept in Derive.')
        if (panelOnly) derive.show(null)
        return
      }
      chooseTab(zone, tab.id, page)
    }
    if (panelOnly) derive.show(null)
  }

  const recoveringSelection = !!error && !!pageSelection && !pageSelection.presentation &&
    failedCreation.current?.reference?.regionId === pageSelection.regionId &&
    failedCreation.current.createdBrowser?.id === pageSelection.browserId && !projection
  const returnInTools = Boolean(windowChrome && controlsCoverPage && workspace && toolsOpen)
  const windowControlsInset = nativeWindowControls ? <span className="survey-window-controls-inset" aria-hidden="true" /> : undefined

  return <section ref={surfaceRef} data-knowledge-surface="survey" className="global-survey-surface" data-sidebar-collapsed={sidebarCollapsed} data-native-window-controls={nativeWindowControls} data-windowed={windowChrome ? '' : undefined}
    style={{ ...surveyThumbnailStyle(config?.browser.surveyThumbnails), '--survey-navigation-width': `${sidebarCollapsed ? 40 : effectiveSidebarWidth}px` } as CSSProperties} aria-label="Survey" hidden={!visible} inert={!visible} aria-hidden={!visible}>
    <nav id={sidebarId} ref={sidebarRef} className={`survey-navigation${isResizing ? ' survey-tabs--resizing' : ''}`} aria-label="Exploration navigation" data-collapsed={sidebarCollapsed} inert={windowChrome ? returnInTools : controlsCoverPage}>
      <KnowledgeSurfaceTitlebar surface="survey" chrome={windowChrome} collapsed={sidebarCollapsed} windowAction={windowAction}
        onToggle={() => setSidebarCollapsed(!sidebarCollapsed)} returnInTools={returnInTools} />
      <aside className="survey-tabs" aria-label="Survey items" data-survey-workspace-id={resourceWorkspaceId ?? undefined}>
        <div className="survey-browsing-controls">
          <SurveyProfilePicker active={visible && !controlsCoverPage} value={profileView} profiles={profiles} unknown={Boolean(profileViewRecovery)} collapsed={sidebarCollapsed} onExpand={() => setSidebarCollapsed(false)}
            onChange={view => { intent.current += 1; setError(null); void useAppStore.getState().setSurveyProfileView(view).then(save => { if (save.reason) setError('The environment view is kept; saving is unconfirmed. ' + save.reason) }).catch(cause => setError(presentError(cause))) }}
            onRefresh={() => void browserProfiles.refresh()} />
          <SurveyPageFinder key={finderProfileId} active={visible && !controlsCoverPage} profileId={finderProfileId}
            current={pageOpening ? null : pageSelection ?? currentBrowser}
            pages={pageBrowsers} hints={pageHints} finderHints={finderHints} titles={itemTitles} tabsByZone={tabsByZone} tabs={tabs}
            onPage={page => setSelection({ kind: 'page', ...page }, 'visit')} onResearch={chooseTab} />
        </div>
        {!sidebarCollapsed && <div className="survey-list-view" role="group" aria-label="Survey order">
          {[false, true].map(grouped => <button key={String(grouped)} type="button" aria-pressed={recents.grouped === grouped}
            title={grouped ? 'Group saved pages using Survey settings' : 'Most recently visited first. Drag to an edge to reorder or onto a page to combine.'}
            onClick={() => { if (recents.grouped !== grouped) useAppStore.getState().setSurveyRecents({ ...recents, grouped }, recents) }}>
            {grouped ? 'Grouped' : 'Recent'}
          </button>)}
        </div>}
        {profileViewRecovery ? <p role="status" className="survey-relation-notice">{profileViewRecovery.issue}</p> : null}
        {pinReadRecovery ? <p className="survey-relation-notice" role="status">{pinReadRecovery.issue}</p> : null}
        {pageReadRecovery ? <p className="survey-relation-notice" role="status" data-survey-page-read-recovery>
          {pageReadRecovery.issue}
          <button type="button" className="survey-tab-view" onClick={() => void useAppStore.getState().retrySurveyPagesRead()}>
            Read original page references again
          </button>
        </p> : null}
        <SurveyItemContextMenu returnFocus={() => contextOrigin.current} {...(contextItem?.kind === 'page' ? pageOptionsFor(contextItem) : itemOptionsFor(contextZone))} grouping={contextZone ? list.groupingFor(contextZone.zoneId, contextOrganization.current) : undefined}>
        {pendingCompositions.length > 0 ? <div className="survey-composition-recovery" role="status">
          {unresolvedCompositions.map(operation => <button key={operation.requestId} type="button" onClick={() => setReviewingComposition(operation.requestId)}>Review combination · {operation.sources.length} {operation.sources.every(source => source.kind === 'page') ? 'pages' : 'items'}</button>)}
          {pendingCompositions.length > unresolvedCompositions.length ? <details><summary>A saved combination record could not be read</summary><p>The original record is kept. Other content and combinations remain available.</p><pre>{JSON.stringify(pendingCompositions.filter(entry => !isSurveyCompositionRecovery(entry)), null, 2)}</pre></details> : null}
        </div> : null}
        {batchNotice ? <div role="status" className="survey-relation-notice">{batchNotice}
          <button type="button" className="survey-tab-view" onClick={() => setBatchNotice('')}>Dismiss</button></div> : null}
        <SurveyItemList selectionScope={selectionScope} onDeriveKey={deriveKey} onExpandSelection={() => setSidebarCollapsed(false)}
          onSelectContentKey={(key, event) => {
            const members = contentMembers()
            const reference = members.get(key)
            if (reference) changeContentSelection(event, reference, members)
          }}
          footer={zoneIds => <SurveyDeriveTools work={derive} visible={showPanel} sources={deriveSources(zoneIds)}
            collapsed={sidebarCollapsed} resume={showDerive} />} recent={recentOrder ? {
          order: recentOrder, pages: ordinaryPages,
          render: mixed => pageItems(ordinaryPages, true, mixed),
          commit: order => useAppStore.getState().setSurveyRecents({ ...recents, order }, recents),
          contentRow() {
            const drag = compositionDrag.current
            if (drag?.researchZoneId) return surveyZoneOrderKey(drag.researchZoneId)
            const source = drag?.sources.length === 1 && drag.sources[0]
            return source && source.kind === 'page' ? surveyPageOrderKey(source) : null
          }
        } : undefined} groupPageCount={zoneIds => {
          let pages = 0
          for (const zoneId of zoneIds) {
            const ids = tabsByZone.get(zoneId)
            if (!ids?.length) return
            for (const id of ids) {
              const regions = membership?.tabsById.get(id)?.regionIds
              if (!regions?.length || regions.some(region => tabs[id]?.regions[region]?.kind !== 'browser')) return
              pages += regions.length
            }
          }
          return pages
        }} groupActions={(zoneIds, clear) => {
          const sets = zoneIds.map(zoneId => captureContent({ kind: 'research', zoneId }))
          return batchMenu(sets.flatMap(set => set ?? []), clear, sets.filter(set => !set).length, true)
        }} onCancelSelection={selectingContent ? cancelSelection : undefined} leading={selectionControls} pinnedZoneIds={pinnedZoneIds} pinnedPages={pageItems(pinnedPages)} todayPages={todayPages} trailing={ordinaryPageRows} pageOrder={{ references: pageReferences, commit(next, expected) {
          const requestId = mintObjectId()
          void useAppStore.getState().executeControl({ schemaVersion: 5, requestId, operation: 'space.survey-list',
            collection: { pageReferences: [...next], expectedPageReferences: [...expected] } }).then(result => {
              if (result.operation !== 'space.survey-list') { setError('The original page order returned another result. Its references are kept.'); return }
              if (result.issues.length) setError(`[${requestId}] ${result.issues.map(issue => issue.message + ' ' + issue.recovery).join(' ')}`)
            }).catch(cause => setError(`[${requestId}] ${presentError(cause)}`))
        } }} composition={{ start: startComposition, canDrop: canCompose, drop: dropComposition }} model={list} titles={itemTitles} selectedZoneId={selectedZoneId}
          selectionKey={!pageOpening && observeWork && selectionListed
            ? pageSelection ? JSON.stringify([selectionKey, pageAddedAt[surveyPageKey(pageSelection)]]) : selectionKey
            : null} sidebarCollapsed={sidebarCollapsed}
          visible={visible && !controlsCoverPage} renderItem={(zoneId, dragHandle, compositionEnabled) => {
          const zone = displayedItems.get(zoneId)
          if (!zone) return <div className="survey-item-row" data-survey-zone-id={zoneId} data-selected={selection?.zoneId === zoneId}>
            {dragHandle}<button type="button" className="survey-item" aria-label="Show retained survey item" onClick={() => chooseZone(zoneId)}><ThemeStatusUnknownIcon size={14} /><strong>Retained exploration</strong></button>
            <span className="survey-relation-notice" role="status">Original source is not confirmed. Its reference is kept.</span>
            <div className="survey-item-shortcuts"><button type="button" className="survey-item-tab-close" aria-label="Remove retained exploration from Survey" title="Remove from Survey" onClick={() => closeItem(zoneId)}><ThemeActionCloseIcon size={12} /></button><SurveyItemOptions {...itemOptionsFor(undefined)} {...pinOptions({ kind: 'zone', zoneId })} rowAction compact title="Retained exploration" /></div>
          </div>
            const status = activity(zone)
            const itemTabs = [...new Set(itemReferences(zone.zoneId).map(reference => reference.tabId))]
            const itemOptions = itemOptionsFor(zone, status.details)
            return <SurveyZoneItem pinned={pinnedKeys.has(surveyPinKey({ kind: 'zone', zoneId }))} selection={selectionFor({ kind: 'research', zoneId: zone.zoneId })} compositionEnabled={compositionEnabled} dragHandle={dragHandle} key={zone.zoneId} zone={zone} title={itemTitle(zone)} glyph={itemGlyph(zone)} selected={selection?.zoneId === zone.zoneId || currentPageZoneId === zone.zoneId}
              showTitle={selectingContent || sidebarCollapsed || itemTabs.length < 2 || Boolean(explorationNames[zone.zoneId]?.trim())}
              tabColumns={itemTabs.length > 1 ? <div className="survey-item-tabs" aria-label={`Tabs in ${itemTitle(zone)}`}>{itemTabs.map(tabId => <SurveyTabColumn hint={tabHints.get(tabId)} zoneId={zone.zoneId} order={itemTabs} active={observeWork && !controlsCoverPage && !sidebarCollapsed} selection={selectionFor({ kind: 'tab', tabId })} compositionEnabled={compositionEnabled} key={tabId} tab={tabs[tabId]!} unconfirmedBrowserRegionIds={unconfirmedBrowserRegionIds} selected={selection?.zoneId === zone.zoneId && selection.active?.tabId === tabId || currentPageOwner?.tab.id === tabId} onSelect={event => activateContent(event, { kind: 'tab', tabId }, () => chooseTab(zone.zoneId, tabId))} onClose={title => closeItemTab(zone.zoneId, tabId, title)} />)}</div> : null}
              onCloseSingleTab={itemTabs.length === 1 ? () => closeItemTab(zone.zoneId, itemTabs[0]!, itemTitle(zone)) : undefined}
              options={<SurveyItemOptions {...itemOptions} rowAction compact />}
              onContextMenu={button => { contextOrigin.current = button; contextOrganization.current = list.stored; setContextItem({ kind: 'zone', zoneId: zone.zoneId }) }} activity={status.summary} activityDescription={status.description} editing={renamingZoneId === zone.zoneId} nameDraft={itemNameDraft.current?.zoneId === zone.zoneId ? itemNameDraft.current : undefined} onEdit={editing => editItemName(zone, editing)}
              onRename={async (name, revision) => { const applied = await useAppStore.getState().setSurveyExplorationName(zone.zoneId, name, revision); if (!applied) setError('The exploration source or name revision is unconfirmed. Your name draft is kept here.'); return applied }} onSelect={(zoneId, event) => activateContent(event, { kind: 'research', zoneId }, () => chooseZone(zoneId))} />
        }} />
        </SurveyItemContextMenu>
      </aside>
      {locationChoice ? <SurveyPanelChoices mode="button" open visible={visible && !controlsCoverPage} choices={locationChoice.choices} facts={useAppStore.getState()}
        onOpenChange={open => { if (!open) setLocationChoice(null) }} onSelect={reference => locationChoice.kind === 'close-page' ? closePage(locationChoice.page, reference) : locationChoice.kind === 'close' ? closeItemTab(locationChoice.zoneId, reference.tabId, locationChoice.subject, reference) : locationChoice.kind === 'note' ? newItemNote(locationChoice.zoneId, reference) : void newItemTab(locationChoice.zoneId, locationChoice.kind, reference)} /> : null}
      {batch ? <SurveyBatchDialog batch={batch} visible={visible && !controlsCoverPage} catalog={catalog}
        dismiss={() => setBatch(null)} report={reportBatch} review={setReviewingComposition}
        complete={source => setSelectedSources(current => current?.filter(item => item !== source))}
        close={steps => { intent.current += 1; void tabClose.requestBatch(steps) }} /> : null}
      {tabClose.dialog}
      {reviewingOperation ? <SurveyCompositionResultDialog key={reviewingOperation.requestId} operation={reviewingOperation} visible={visible && !controlsCoverPage} onClose={() => setReviewingComposition(null)} /> : null}
      {movingSources ? <SurveyMoveTabsDialog onUnconfirmed={setReviewingComposition} onMoved={() => {
        setSelectedSources(current => current?.filter(source => !movingSources.includes(source)))
        if (movingIntent?.createSurveyGroup && movingIntent.surveyGroupId) list.setRenamingGroupId(movingIntent.surveyGroupId)
      }} {...(movingIntent ?? {})} sources={movingSources} catalog={catalog} visible={visible && !controlsCoverPage} onClose={() => { setMovingSources(null); setMovingIntent(null) }} /> : null}
      <div className="survey-sidebar-actions"><button type="button" className="survey-new-page" aria-label="New webpage" title="New browser" disabled={opening} onClick={() => void openBrowser('about:blank', true)}><ThemeActionCreateBrowserIcon size={16} /><span>New browser</span></button>
        <Menu.Root modal={false} open={visible && !controlsCoverPage && createMenuOpen} onOpenChange={setCreateMenuOpen}>
          <Menu.Trigger asChild><button type="button" className="survey-icon-button" aria-label="New browser options" title="New browser options" disabled={opening}><ThemeNavigationDisclosureIcon size={12} /></button></Menu.Trigger>
          <Menu.Portal><Menu.Content className="tab-context-menu" align="start" side="top" sideOffset={4} collisionPadding={8}>
            <Menu.Item className="tab-context-menu__item" onSelect={() => void openBrowser('about:blank', true, 'private')}><ThemeObjectBrowserIcon size={14} /><span>New private page</span></Menu.Item>
            {canReopen && finderProfileId ? <Menu.Item className="tab-context-menu__item"
              onSelect={() => void useAppStore.getState().reopenClosedBrowser({ survey: true, profileId: finderProfileId })}>
              <ThemeObjectBrowserIcon size={14} />{browserShortcutTitle('reopen')}
            </Menu.Item> : null}
          </Menu.Content></Menu.Portal>
        </Menu.Root>
      </div>
      <div className="survey-item-actions" role="group" aria-label="Current exploration actions">{options}
        {currentBrowser && currentBrowser.url !== 'about:blank' && currentPanel ? <button type="button" className="survey-tab-view" aria-label="Save to Recall" title="Save this finding to Recall" onClick={saveToRecall}>
          <ThemeActionCollectSourcesIcon size={14} />{sidebarCollapsed ? null : <span>Save to Recall…</span>}
        </button> : null}
      </div>
      <SidebarResizeHandle ref={resizeHandle} className="survey-width-handle" aria-controls={sidebarId}
        aria-label="Resize Survey items" title="Drag to resize Survey items · Double-click or Enter to reset"
        hidden={sidebarCollapsed} minWidth={minWidth} maxWidth={maxWidth} width={effectiveSidebarWidth} resizing={isResizing}
        onWidthChange={setSidebarWidth} onResizeStart={onResizeStart} onResizeReset={onResizeReset} />
    </nav>
    <div className="survey-content">
      <div className="survey-page-content" inert={!pageVisible} aria-hidden={!pageVisible} hidden={panelOnly}>
        {reconnected && reconnected === failedCreation.current && pageSelection?.regionId === reconnected.reference?.regionId &&
          pageSelection?.browserId === reconnected.createdBrowser?.id && projection ? <div className="survey-relation-notice" role="status">
            The original page is open. It hasn’t been added to the Survey list yet.{' '}
            <Button type="button" variant="secondary" disabled={opening} onClick={() => void openBrowser(reconnected.url)}>Add to Survey</Button>
          </div> : null}
        {error ? <div className="survey-error" role="alert">
          <span>{error}</span>
          <div className="survey-error__actions">
            {failedCreation.current?.createdBrowser ? <Button type="button" disabled={opening} onClick={showOriginalPage}>Show original page</Button> : null}
            {failedCreation.current && !failedCreation.current.admission?.issues.some(issue => issue.code === 'SURVEY_PAGE_MEMBERSHIP_SUPERSEDED') ? <Button type="button" disabled={opening} onClick={() => void openBrowser(query.trim() ? query : 'about:blank')}>{failedCreation.current.admission ? 'Retry Survey registration' : recoveringSelection ? 'Reconnect and add to Survey' : 'Retry original item'}</Button> : null}
          </div>
        </div> : null}
        {Object.entries(itemBrowserRecoveries).map(([key, recovery]) => <div key={key} className="survey-error" role="alert" data-survey-browser-recovery={recovery.preparation.reference?.regionId}>
          <span>{recovery.message}</span>
          <div className="survey-error__actions"><Button type="button" disabled={recovery.pending} onClick={() => void createItemBrowser(recovery.preparation)}>{recovery.pending ? 'Retrying original page…' : 'Retry original page'}</Button></div>
        </div>)}
        {pageOpening ? <SurveyOpeningPage opening={pageOpening} /> : pageSelection ? <>{pageSelection.presentationReadRecovery ? <div className="survey-relation-notice" role="status">{pageSelection.presentationReadRecovery.issue}</div> : null}
          {projection ? <WorkspaceWorkbench workspaceId={projection.displayWorkspaceId}
          projection={projection} viewOwnership="projection" viewTargets={viewTargets} visible={pageVisible}
          projectionHeader={pageHeaderOwner?.surface.kind === 'browser' ? <SurveyPageTabHeader tabId={pageHeaderOwner.tab.id} browser={pageHeaderOwner.surface}
            visible={pageVisible} leadingChrome={windowControlsInset} creating={opening}
            onClose={() => closePage(pageSelection)} onCreate={() => void openBrowser('about:blank', true)} /> : null}
          leadingChrome={windowControlsInset} onCreateTab={groupId => void newBrowserTab(projection.displayWorkspaceId, groupId)} />
          : recoveringSelection ? null : <div role="status" className="survey-relation-notice">
            {pageSelection.presentation ? <>The selected Tab location is not confirmed. The original Browser and saved selection are kept.
              <button type="button" className="note-text-button" onClick={() => setSelection({ kind: 'page', regionId: pageSelection.regionId, browserId: pageSelection.browserId })}>Show original page</button></>
              : 'The original Browser Region is not confirmed. Its page reference is kept; inspect the same Region and Browser before choosing its original location.'}
          </div>}</> : !selection ? <BrowserStartPage config={resolveBrowserStartPage(config?.browser.startPage)} visible={pageVisible} historyRevision={historyRevision}
          historyTarget={workspace && !profileViewRecovery && (profileView.kind === 'default' || profileView.profileId === defaultProfileId) ? { kind: 'workspace', workspaceId: workspace.id } : null}
          onChooseHistory={value => { setQuery(value); browserInput.current?.submit(value) }}>
          <form className="browser-start-page__input" onSubmit={event => { event.preventDefault(); browserInput.current?.submit() }}>
            <BrowserAddressInput ref={browserInput} value={query} aria-label="Search or enter a web address" placeholder="Search or enter a web address" disabled={opening} historyTarget={workspace && !profileViewRecovery && (profileView.kind === 'default' || profileView.profileId === defaultProfileId) ? { kind: 'workspace', workspaceId: workspace.id } : null} onValueChange={value => { setQuery(value); setError(null) }} onSubmit={value => { if (value.trim()) void openBrowser(value) }} onHistoryNotice={setInputHistoryNotice} onHistoryChange={() => setHistoryRevision(value => value + 1)} onDeferredHistoryFailure={message => useAppStore.getState().reportError(message, { kind: 'process-degraded' })} />
            <button type="submit" aria-label="Search or open page" disabled={opening || !query.trim()}>{opening ? <ThemeStatusLoadingIcon animation="spin" size={16} /> : <ThemeActionOpenExternalIcon size={16} />}</button></form>{inputHistoryNotice ? <p className="survey-relation-notice" role="status">{inputHistoryNotice}</p> : null}
        </BrowserStartPage> : <>
          {currentZone && !items.some(item => item.zoneId === currentZone.zoneId) ? <div className="survey-relation-notice" role="status">
            This work surface is outside the Survey list. Its content and selection are kept. Start an independent research from the page’s Research in Survey action.
          </div> : null}
          <WorkbenchZone zoneId={selection.zoneId} catalog={catalog} projection={projection} viewTargets={viewTargets}
            onCreateTab={(displayWorkspaceId, groupId) => void newBrowserTab(displayWorkspaceId, groupId)}
            onStartBrowsing={() => void openBrowser('about:blank', true)} leadingChrome={windowControlsInset} visible={pageVisible} />
        </>}
        {list.error ? <div className="survey-relation-notice" role="alert">{list.error}</div> : null}
      </div>
      <SurveyDeriveWorkspace work={derive} visible={showPanel} onPage={showSource} />
      {workspace && (toolsVisited || toolsOpen) ? <aside ref={managementRef} id="survey-management" className="survey-management" aria-label="Browser management controls" hidden={!toolsOpen} inert={!toolsOpen || !visible} aria-hidden={!toolsOpen || !visible}>
        <header data-knowledge-window-tools={returnInTools ? '' : undefined} data-native-controls={windowChrome?.nativeControls}>
          <strong>Browser tools · {workspace.name}</strong>
          {returnInTools && windowChrome && <WindowReturnButton chrome={windowChrome} className="survey-icon-button" />}
          <button type="button" aria-label="Close browser management" onClick={() => setToolsOpen(false)}><ThemeActionCloseIcon size={14} /></button>
        </header>
        <BrowserToolsPanel workspace={workspace} visible={observeWork && toolsOpen} />
      </aside> : null}
    </div>
    <SurveyRecallCapture target={visible && !controlsCoverPage ? recallCapture : null} onClose={() => setRecallCapture(null)} />
    <TopicKnowledgeCapture target={visible && !controlsCoverPage ? capture : null} onClose={() => setCapture(null)} onSaved={(entry, noteIds = []) => {
      if (!noteIds.length) return
      void (async () => {
        const result = await api.topics.call('topic.inspect', { topicId: entry.topicId })
        if (!result.topic || result.topic.readError) throw new Error('Knowledge was saved. Its Topic content identity is unconfirmed; Note history is kept.')
        const topic = result.topic
        await recordNotebookChanges(noteIds.map(noteId => ({ kind: 'organize', noteId,
          topic: { topicId: entry.topicId, spaceId: directoryIdentity(topic.hostId, topic.directoryPath) } })), 'topic-knowledge:' + entry.entryId)
      })().catch(cause => setError(presentError(cause)))
    }} />
  </section>
})

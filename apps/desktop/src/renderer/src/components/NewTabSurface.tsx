import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { SurfaceState } from './SurfaceState'
import { useWorkbenchWindowDocument } from '../lib/workbench-document'
import { useLauncherMotePreferences } from '../lib/workbench-session-subscriptions'
import { MoteWorkfaceContext } from '../lib/mote-workface'
import { AgentAvatar } from './AgentAvatar'
import type { ComposerInsertionHandle } from '@agentmux/client-ui/composer-insertion'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { TERMINAL_FONT_SIZE_DEFAULT, isScratchWorkspaceId } from '../../../shared/contracts'
import { launcherWorkspacePath, lifecycleNotification, notificationEventIdentity, useAppStore, warmTerminalKey, currentCoreSpatialGraph } from '../store'
import { originalSourceEntryForSelection, originalSourceLauncherExecution, originalSpaceWorkspace, originalRawSourceOccurrenceConfirmed, isOriginalSourceWorkspaceProjection } from '../lib/original-space-navigation'
import { useWorkbenchBrowserPresentation, useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { mainRegionReference, workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { originalTopicAddress } from '../../../shared/space-addresses'
import { confirmsDirectoryTopic } from '../lib/directory-topic-location'
import { workbenchDisplayGroupMatches, workbenchTabDisplayWorkspaceId } from '../lib/workbench-resource-display'
import { currentHostCheck } from '../lib/host-check'
import { formatPathForDisplay } from '../lib/copy-path-display'
import { defaultExecutorChoice, executorNeedsAvailabilityRetry, hostExecutorInventoryMatches, executorsForHost } from '../lib/executors'
import { executorAllowsInteraction, executorLaunchOptions } from '@agentmux/core/executor-contract'
import { allowsAgentDerivedExecutor } from '@agentmux/core/agent-derived-actions'
import { useLauncherExecutorRecovery } from '../hooks/useLauncherExecutorRecovery'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useLauncherInputs } from '../lib/launcher-inputs'
import { EMPTY_LAUNCH_OPTION_SELECTION } from '../lib/launcher-option-draft'
import { useComposerAttachments } from '../lib/use-composer-attachments'
import { expandSemanticReferences, parseComposerDraft } from '@agentmux/client-ui/composer-semantic-reference'
import { launcherCanLaunch, launcherSubmitShortcut } from '../lib/launcher-submit'
import { resolveLauncherWorkspaceId } from '../lib/launcher-workspace'
import { warmLauncherId, warmTerminalForLauncher, warmTerminalPreview } from '../lib/warm-terminal-preview'
import { ComposerCompletionEditor } from '@agentmux/client-ui/components/ComposerCompletionEditor'
import { useComposerCandidates, skillComposerSuggestion } from '../lib/use-composer-candidates'
import { LaunchRefine } from './LaunchOptionControls'
import { isMacPlatform } from '../lib/host-platform'
import { api } from '../lib/api'
import { AgentComposerTools } from './AgentComposerTools'
import { ComposerReferenceTool } from '@agentmux/client-ui/components/ComposerReferenceTool'
import { ComposerFeedback, useComposerFeedback } from './ComposerFeedback'
import { AgentLifecycleFeedback } from './AgentLifecycleFeedback'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import { LauncherSecondarySurfaces } from './LauncherSecondarySurfaces'
import { launcherProjectTools } from '../lib/launcher-project-tools'
import { LauncherMoteAction } from './LauncherMoteAction'
import { LauncherResumePicker } from './LauncherResumePicker'
import { isInboxLauncher, prepareInboxAgent } from '../lib/inbox-agent-launcher'
import { defaultTopicProjectName } from '../lib/topic-creation-authorization'
import { LauncherEnvironment, type PendingProject } from './LauncherEnvironment'
import { LauncherAgentDevice } from './LauncherAgentDevice'
import type { LauncherExecutionSelection } from '../store'
import { ComposerFileReferences } from './ComposerFileReferences'
import { AgentExecutorPicker } from './AgentExecutorPicker'
import { LauncherAvailabilityNotice } from './LauncherAvailabilityNotice'
import { DEFAULT_LAUNCHER_SECTIONS, initializeLauncherState, useLauncherInputReady, useLauncherState, type LauncherSection, type LauncherSectionMode } from '../lib/launcher-state'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { confirmedScratchTopicPhysicalPath, scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { primaryMoteExecutorId, primaryMoteHasBot } from '../lib/primary-mote-executor'
import { SettingsNavigation } from './SettingsNavigation'
import { useContext } from 'react'
import { WorkbenchProjectionContext } from '../lib/workbench-projection'
import { resolveBrandHero } from '../lib/brand-hero'
import { useShallow } from 'zustand/react/shallow'
import { shallow } from 'zustand/shallow'
import { AgentOperationFeedback } from './AgentOperationFeedback'
import { launcherSourceExecution, launcherSourceMatches } from '../lib/launcher-source'
import { useSourceLauncher } from '../hooks/useSourceLauncher'
import { SourceAvailability } from './SourceAvailability'
import { SourceLauncherRequest } from './SourceLauncherRequest'
import { mountedAgentOpenKey, type MountedAgentOpenInput } from '../lib/space-mount-launch'
import { ordinarySourceLauncherRequests, sendSourceLauncherRequest, sourceLauncherDestination } from '../lib/source-launcher-request'
import { newSourceAgentInput } from '../lib/new-source-agent-input'
import { SourceCoordinatorRequests } from './SourceCoordinatorRequests'
import { focusLauncherId, type FocusLauncherTarget } from '../lib/focus-project-launcher'
import { focusLaunchOrigin } from '../lib/focus-launch-origin'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'

const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeActionCollapseIcon = semanticIconComponent('action.collapse')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeActionStartIcon = semanticIconComponent('action.start')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')


function shouldFocusLauncherPrompt(input: HTMLElement): boolean {
  // A returning chooser restores its trigger's expanded state in this commit.
  return !input.closest('.launch-surface')?.querySelector('.launcher-tools button[aria-haspopup="dialog"][aria-expanded="true"]')
}

type NewTabSurfaceProps = {
  /** Hidden Workbench slots stay mounted, but only the visible launcher may own the warm PTY. */
  visible?: boolean
} & ({
  /** A project can own an unsent task before the user chooses a Zone and Group. */
  pendingProject: PendingProject & { draftId: string }
  tabGroupId?: never
  tabId?: never
  regionId?: never
  emptyGroupWorkspaceId?: never
  creationTarget?: never
  focusProject?: never
} | {
  pendingProject?: never
  tabGroupId: string
  tabId?: string
  regionId?: string
  /** Ordinary empty Group owner; global selection belongs to a different workface. */
  emptyGroupWorkspaceId?: string
  /** Confirmed empty Zone; materialize only on an explicit action. */
  creationTarget?: { workspaceId: string; displayWorkspaceId: string; zoneId: string }
  focusProject?: {
    spaceIds: readonly string[]
    target: FocusLauncherTarget
    current(): boolean
    valid(): boolean
    checkLocations: ReactNode
    onMaterialized(reference: WorkbenchProjectionSelection): void
  }
})

function emptyLauncherLocation(state: ReturnType<typeof useAppStore.getState>, workspaceId: string, zoneId: string) {
  const workspace = state.config?.workspaces.find(item => item.id === workspaceId)
  const zone = workbenchSelectionCatalog(state).zones.find(item => item.zoneId === zoneId)
  if (!workspace || workspace.closeout || !zone || zone.kind === 'unknown' || zone.issue ||
    zone.workspaceId !== workspaceId || zone.hostId !== workspace.hostId || !zone.directoryPath) return
  const binding = state.spaceZoneBindings[zoneId]
  if (workspace.id === SCRATCH_WORKSPACE_ID && zone.kind === 'home' && (binding?.topicId || zone.directoryPath !== workspace.path)) {
    const topics = scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)
    const matches = topics?.filter(item => originalTopicAddress(workspace, item, state.spaceZoneBindings)?.zoneId === zoneId)
    const topic = matches?.length === 1 ? matches[0] : undefined
    if (!topic || binding?.topicId && binding.topicId !== topic.id ||
      confirmedScratchTopicPhysicalPath(workspace, topic) !== zone.directoryPath) return
    return { hostId: workspace.hostId, path: zone.directoryPath, topicId: topic.id, name: topic.title || topic.id }
  }
  if (workspace.path !== zone.directoryPath || zone.projectTopic && !confirmsDirectoryTopic(binding, workspace, zone.projectTopic.topicId)) return
  return { hostId: workspace.hostId, path: zone.directoryPath, name: zone.projectTopic?.title ?? workspace.name,
    directoryTopicId: zone.projectTopic?.topicId, ownerSpaceId: zone.projectTopic && binding?.spaceId }
}

export function NewTabSurface({
  tabGroupId,
  tabId,
  regionId,
  emptyGroupWorkspaceId,
  creationTarget,
  focusProject,
  pendingProject,
  visible = true
}: NewTabSurfaceProps) {
  const presentationActive = useWorkbenchPresentationActive()
  const presentation = useWorkbenchBrowserPresentation()
  const originalInputReady = useLauncherInputReady()
  const projection = useContext(WorkbenchProjectionContext)
  const emptyWorkspaceId = !tabId && !regionId ? emptyGroupWorkspaceId : undefined
  const ordinaryEmptyGroup = emptyWorkspaceId !== undefined && !isOriginalSourceWorkspaceProjection(emptyWorkspaceId)
  const virtualProject = focusProject !== undefined || pendingProject !== undefined
  const projectScopedLauncher = virtualProject || ordinaryEmptyGroup || !!creationTarget
  const pendingRead = Boolean(pendingProject && !originalInputReady)
  const settings = useContext(SettingsNavigation)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const launcherActions = useRef<HTMLDivElement>(null)
  const operationHosts = useAppStore(useShallow(useMemo(() => {
    let references: ReturnType<typeof useAppStore.getState>['agentOperations'] | undefined
    let hosts: string[] = []
    return (state: ReturnType<typeof useAppStore.getState>) => {
      if (state.agentOperations !== references) {
        references = state.agentOperations
        hosts = regionId ? [...new Set(Object.values(references).filter(operation => operation.subject.regionId === regionId)
          .map(operation => operation.subject.hostId))] : []
      }
      return hosts
    }
  }, [regionId])))
  const [regionHeight, setRegionHeight] = useState<number | null>(null)
  const restoreAgentsFocus = useRef<LauncherSectionMode | null>(null)
  const [documentVisible, setDocumentVisible] = useState(() => !document.hidden)
  const motionActive = visible && presentationActive && documentVisible
  useLayoutEffect(() => {
    const surface = surfaceRef.current
    if (!motionActive || !surface) return
    const measure = () => {
      const height = surface.getBoundingClientRect().height
      if (height > 0) setRegionHeight(current => current === height ? current : height)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(surface)
    return () => observer.disconnect()
  }, [motionActive])
  useEffect(() => {
    if (!visible || !presentationActive) return
    const changed = () => setDocumentVisible(!document.hidden)
    changed()
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [visible, presentationActive])
  const mote = useContext(MoteWorkfaceContext)
  const { moteId, moteExecutor } = useLauncherMotePreferences(tabId, mote?.workspace.id, mote?.topic.id)
  const [executorId, setExecutorId] = useState(() => {
    const surface = tabId && regionId ? useAppStore.getState().tabs[tabId]?.regions[regionId] : undefined
    return (surface?.kind === 'launcher' ? surface.executorId : undefined) ?? moteExecutor ?? ''
  })
  const [manualChoice, setManualChoice] = useState<{ regionId: string | undefined; executorId: string; moteId?: string | undefined } | null>(null)
  const insertionRef = useRef<ComposerInsertionHandle>(null)
  // Every Launcher has an input owner, including a Workspace's first empty Tab Group.
  const launcherId = pendingProject ? pendingProject.draftId : focusProject ? focusLauncherId(focusProject.target) : creationTarget && !regionId
    ? `zone:${JSON.stringify([creationTarget.zoneId, creationTarget.displayWorkspaceId, tabGroupId])}`
    : warmLauncherId({ tabGroupId, regionId })
  const sourceValue = useLauncherState(state => pendingProject ? undefined : state.drafts[launcherId]?.sourceExecution)
  const focusArrangement = useLauncherState(state => virtualProject ? state.drafts[launcherId]?.focusProject : undefined)
  const sourceInputs = useAppStore(state => state.mountedSpaceInputs)
  const rawSourceSelection = useAppStore(state => !projectScopedLauncher && Boolean(state.workbenchSpaceSelection?.sourceRuntimeId &&
    !isOriginalSourceWorkspaceProjection(state.workbenchSpaceSelection.workspaceId)))
  const rawSourceUnknown = useAppStore(state => rawSourceSelection && !originalRawSourceOccurrenceConfirmed(state, currentCoreSpatialGraph()))
  // A registered Source beside an ordinary Tab is context, not the Launcher's execution owner.
  const implicitSourceKey = useAppStore(state => projectScopedLauncher || rawSourceSelection || !tabId || !state.tabs[tabId]?.source
    ? undefined : originalSourceEntryForSelection(state)?.key)
  const implicitSourceObservation = useAppStore(state => implicitSourceKey ? state.mountedSpaceObservations[implicitSourceKey] : undefined)
  const implicitSource = useMemo(() => implicitSourceKey ? originalSourceLauncherExecution(useAppStore.getState(), tabId, regionId, currentCoreSpatialGraph()) : undefined,
    [implicitSourceKey, sourceInputs, implicitSourceObservation, tabId, regionId])
  let sourceExecution: ReturnType<typeof launcherSourceExecution>, sourceSelectionIssue: string | undefined
  try { sourceExecution = sourceValue === undefined ? implicitSource : launcherSourceExecution(sourceValue) } catch (cause) { sourceSelectionIssue = presentError(cause) }
  const sourceMode = sourceValue !== undefined || implicitSourceKey !== undefined || rawSourceUnknown
  const sourceLauncher = useSourceLauncher(sourceExecution, motionActive && !moteId)
  const { prompt, setPrompt, names, setName, optionsByProvider, selectOption } = useLauncherInputs(regionId, launcherId)
  const retainedSourceRequests = useMemo(() => {
    try { return { inputs: ordinarySourceLauncherRequests(sourceInputs, launcherId), issue: undefined } }
    catch (cause) { return { inputs: [], issue: presentError(cause) } }
  }, [sourceInputs, launcherId])
  const promptDisplayText = useMemo(() => parseComposerDraft(prompt).map(part =>
    'text' in part ? part.text : part.reference.label).join(''), [prompt])
  const [optionsExpanded, setOptionsExpanded] = useState(false)
  const [fileReferencesScope, setFileReferencesScope] = useState<string | null>(null)
  useEffect(() => { if (!motionActive) setOptionsExpanded(false) }, [motionActive])
  const sourceSlot = tabId && regionId ? { kind: 'region' as const, tabId, regionId }
    : focusProject && sourceExecution ? { kind: 'new-work' as const, zoneId: sourceExecution.target.zoneId, launcherId } : undefined
  const operationKey = sourceMode && sourceExecution && sourceSlot ? mountedAgentOpenKey(sourceExecution.target, sourceSlot) : launcherId
  const [busy, setBusy] = useState<{ kind: 'agent' | 'terminal' | 'browser' | 'note'; key: string } | null>(null)
  const activeOperation = useRef<string | null>(null)
  const busyKind = busy?.key === operationKey ? busy.kind : null
  const [executionPreparing, setExecutionPreparing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const config = useAppStore((state) => state.config)
  // One resolver owns hero art; the stylesheet only places whatever image this surface is given.
  const launcherHero = resolveBrandHero('banner', config?.appearance.appIcon, config !== null).art
  const activeWorkspaceId = useAppStore(state => pendingProject ? null : state.activeWorkspaceId)
  const tabWorkspaceId = useAppStore((state) => tabId ? state.tabs[tabId]?.workspaceId : undefined)
  const launcherWorkspaceId = useAppStore(state => {
    const surface = tabId && regionId ? state.tabs[tabId]?.regions[regionId] : undefined
    return surface?.kind === 'launcher' ? surface.workspaceId : undefined
  })
  const agentTarget = useAppStore(state => {
    const surface = tabId && regionId ? state.tabs[tabId]?.regions[regionId] : undefined
    return surface?.kind === 'launcher' ? surface : undefined
  })
  const topicPreparation = useAppStore(state => tabId ? state.tabs[tabId]?.topicPreparation : undefined)
  const primaryBotUnconfirmed = useAppStore(state => Boolean(tabId && prompt && state.tabs[tabId]?.topicId === PMO_TEAMS_TOPIC_ID &&
    primaryMoteHasBot(state) && !primaryMoteExecutorId(state)))
  const explicitExecutorChoice = Boolean(moteExecutor || manualChoice?.regionId === regionId && manualChoice?.moteId === moteId && manualChoice?.executorId === executorId)
  const ordinaryExecutorId = primaryBotUnconfirmed && !explicitExecutorChoice ? '' : executorId
  const detections = useAppStore((state) => state.executorDetections)
  const detectExecutors = useAppStore((state) => state.detectExecutors)
  const launchAgent = useAppStore((state) => state.launchAgent)
  const prewarmTerminal = useAppStore((state) => state.prewarmTerminal)
  const releaseWarmTerminal = useAppStore(state => state.releaseWarmTerminal)
  const controlNavigation = useAppStore(state => !virtualProject && (state.workbenchNavigationInputPolicy !== null ||
    state.workbenchSpaceSelection !== null && state.workbenchSpaceSelection.tabId === null))
  // A visible Tab can contain an unselected Launcher created by Control. Only its
  // selected Region may acquire input; the original empty-group Launcher has no Region.
  const inputRegionActive = useAppStore(state => {
    if (virtualProject) return true
    if (ordinaryEmptyGroup) return state.layouts[creationTarget?.displayWorkspaceId ?? emptyWorkspaceId!]?.activeGroupId === tabGroupId
    if (!tabId || !regionId) return tabId === undefined && regionId === undefined
    if (state.tabs[tabId]?.regions[regionId]?.kind !== 'launcher') return false
    const reference = (presentation.surface === 'mote' || presentation.surface === 'recall') ? presentation.reference : mainRegionReference(state.workbenchSpaceSelection)
    return reference ? reference.tabId === tabId && reference.regionId === regionId
      : !presentation.surface && state.tabs[tabId]?.layout.activeRegionId === regionId
  })
  const terminalThemeId = useAppStore((state) => state.config?.appearance.terminalTheme)
  const terminalFontSize = useAppStore(
    (state) => state.config?.appearance.terminalFontSize ?? TERMINAL_FONT_SIZE_DEFAULT
  )
  // 卡片上写「Start in ⟨谁⟩」的那个 Workspace，与五个启动动作真正落进去的那个，必须是**同一次**
  // 判定（resolveLauncherWorkspaceId）。分开算的症状不是报错：标题写着 A、点下去建到 B。
  const resolvedWorkspaceId = resolveLauncherWorkspaceId({
    launcherWorkspaceId,
    launcherTabWorkspaceId: tabWorkspaceId ?? focusProject?.target.workspaceId ?? creationTarget?.workspaceId ?? emptyWorkspaceId,
    activeWorkspaceId
  })
  const workspace = useMemo(() => {
    const state = useAppStore.getState()
    return originalSpaceWorkspace(projectScopedLauncher ? { ...state, workbenchSpaceSelection: null } : state,
      resolvedWorkspaceId, currentCoreSpatialGraph())
  }, [projectScopedLauncher, resolvedWorkspaceId, config, sourceInputs, implicitSourceObservation, rawSourceUnknown])
  const projectDeviceName = useAppStore(state => sourceMode && workspace ? state.meshSourceNames.get(workspace.hostId) : undefined)
  const projectHostId = pendingProject?.hostId ?? workspace?.hostId
  const host = config?.hosts.find(candidate => candidate.id === projectHostId)
  const explicitAgentWorkspaceId = pendingProject ? undefined : focusArrangement?.agentWorkspaceId ?? agentTarget?.agentWorkspaceId ?? undefined
  const splitExecution = explicitAgentWorkspaceId !== undefined
  const agentWorkspace = splitExecution ? config?.workspaces.find(item => item.id === explicitAgentWorkspaceId) : workspace
  const splitWorkspaceSupported = Boolean(workspace && agentWorkspace && !isScratchWorkspaceId(workspace.id) && !isScratchWorkspaceId(agentWorkspace.id))
  const splitProjectUnsupported = Boolean(workspace && isScratchWorkspaceId(workspace.id) || agentWorkspace && isScratchWorkspaceId(agentWorkspace.id))
  const agentHostId = pendingProject ? host?.id : agentWorkspace?.hostId
  const agentHost = config?.hosts.find(candidate => candidate.id === agentHostId)
  const providerCatalog = useAppStore(state => agentHost ? state.providerCatalogsByHost?.[agentHost.id] : undefined)
  const usesHostInventory = !sourceMode && (splitExecution || agentHost?.kind === 'ssh')
  const inventory = useAppStore(state => agentHostId ? state.hostExecutorInventories[agentHostId] : undefined)
  const displayedExecutorId = sourceMode ? sourceLauncher.executorId ?? ''
    : virtualProject ? focusArrangement?.executorId || ordinaryExecutorId
      : splitExecution ? agentTarget?.agentExecutor?.executorId ?? '' : ordinaryExecutorId
  const checkAgents = (hostId: string, options?: { onlyUnconfirmed?: boolean }) => sourceMode ? sourceLauncher.refresh() : detectExecutors(hostId, { ...options, ...(splitExecution ? { source: 'host' as const } : {}) })
  const localHome = useAppStore(state => state.localHome)
  // Runtime prepares a bound Topic in its own directory. Keep the original
  // Workspace as the launch request identity, and show the effective location.
  const focusLocation = focusProject?.target
  const destination = focusLocation ?? creationTarget
  const emptyCatalog = useAppStore(state => creationTarget ? workbenchSelectionCatalog(state) : undefined)
  const focusSnapshot = useAppStore(state => destination?.workspaceId === SCRATCH_WORKSPACE_ID ? state.scratchTopicSnapshots[destination.workspaceId] : undefined)
  const focusBinding = useAppStore(state => destination ? state.spaceZoneBindings[destination.zoneId] : undefined)
  const emptyLocation = useMemo(() => creationTarget
    ? emptyLauncherLocation(useAppStore.getState(), creationTarget.workspaceId, creationTarget.zoneId) : undefined,
    [creationTarget?.workspaceId, creationTarget?.zoneId, emptyCatalog, focusSnapshot, focusBinding, workspace])
  const focusLayout = useAppStore(state => focusLocation ? state.layouts[focusLocation.displayWorkspaceId] : undefined)
  // A stale location stays visible for review, but only a confirmed original
  // resource may supply the project directory to tools or a new Agent.
  const locationConfirmed = useMemo(() => creationTarget ? !!emptyLocation : !focusProject || focusProject.valid(),
    [creationTarget, emptyLocation, focusProject, focusBinding, focusSnapshot, focusLayout, workspace])
  const topicId = useAppStore(state => workspace?.id === SCRATCH_WORKSPACE_ID && tabId ? state.tabs[tabId]?.topicId : emptyLocation?.topicId)
  const topicSnapshot = useAppStore(state => topicId && workspace ? state.scratchTopicSnapshots[workspace.id] : undefined)
  const topic = useMemo(() => {
    if (!workspace || !topicSnapshot) return
    return scratchTopicsForWorkspace({ [workspace.id]: topicSnapshot }, workspace)?.find(item => item.id === topicId)
  }, [topicId, topicSnapshot, workspace])
  const inboxSurface = !virtualProject && !sourceMode && !mote && !splitExecution &&
    !presentation.survey && (!presentation.surface || presentation.surface === 'space') &&
    (!projection || projection.presentationId === 'workbench-tab')
  const inbox = useAppStore(state => inboxSurface &&
    isInboxLauncher(state, workspace, tabGroupId, tabId, regionId, creationTarget?.zoneId))
  const inboxName = useAppStore(state => inbox ? defaultTopicProjectName(state) : undefined)
  // Preparing a Topic can remount its Launcher before the Agent consumes it.
  // Keep the Shell opt-in through that transition, including a retry after restart.
  const autoWarmTerminal = originalInputReady && !inbox && !agentTarget?.inboxTopicId && !virtualProject && presentation.surface !== 'focus'
  const effectiveWorkspacePath = !locationConfirmed ? null : focusLocation ? focusLocation.path
    : workspace ? launcherWorkspacePath(useAppStore.getState(), workspace, topicId) : null
  const topicDirectory = focusLocation?.topicId ? scratchTopicDirectoryName(focusLocation.topicId)
    : workspace && topic ? scratchTopicLogicalPath(workspace, topic) ?? undefined : undefined
  const executionTopicDirectory = locationConfirmed ? topicDirectory : undefined
  const executionWorkspace = workspace && effectiveWorkspacePath ? { ...workspace, path: effectiveWorkspacePath } : workspace
  const composerResourceWorkspace = locationConfirmed ? executionWorkspace : undefined
  const location = useMemo(() => {
    // A virtual Launcher has no Tab. Keep its confirmed location until the
    // user reselects it, and recheck that exact Topic and Zone before acting.
    if (workspace && focusLocation) return { ...workspace, name: focusLocation.context.label, hostId: focusLocation.hostId, path: focusLocation.path }
    if (workspace && emptyLocation) return { ...workspace, name: emptyLocation.name, path: emptyLocation.path }
    return workspace && topic && effectiveWorkspacePath ? { ...workspace, name: topic.title || topic.id, path: effectiveWorkspacePath } : workspace
  }, [workspace, topic, effectiveWorkspacePath, focusLocation, emptyLocation])
  const displayPath = location ? formatPathForDisplay(location.path, {
    home: host?.kind === 'local' ? localHome : '', copyPathsAsAbsolute: config?.copyPathsAsAbsolute
  }) : ''
  const storedHostCheck = useAppStore((state) => workspace ? state.hostChecks[workspace.hostId] : undefined)
  const hostCheck = host ? currentHostCheck(storedHostCheck, host) : undefined
  // Only show a warm shell created for this exact host and working directory.
  // It remains outside the ordinary Session list until the user claims it.
  const warmKey = workspace && effectiveWorkspacePath ? warmTerminalKey(workspace.hostId, effectiveWorkspacePath) : null
  const projectTools = launcherProjectTools(workspace, config, sourceMode, sourceExecution)
  const warmTerminal = useAppStore(state => !projectTools.warmTerminal || focusProject ? null : warmTerminalForLauncher(
    warmKey === null ? undefined : state.warmTerminals[warmKey], launcherId))
  // 「这次启动来自哪个 launcher Region」——五个动作共用的同一个实参，只在这里算一次。
  // 手抄五遍时任何一处写成 `regionId ? …`（漏掉 tabId）都会让那一个动作静默丢掉 launcher 上下文，
  // 于是它按活动 Workspace 解析——正是 createNote 已经犯过的那个缺陷的另一种入口。
  const launcherRef = tabId && regionId ? { tabId, regionId } : undefined
  // 「这个槽在我眼里是什么样」只判一次，落点在 warmTerminalPreview。要显示哪个 session、要不要显示
  // 「正在预热」、槽在不在，分开算必然漂移，症状是转圈提示归 A 而终端画面归 B 这种自相矛盾的画面。
  const warmPreview = warmTerminalPreview({
    warmTerminal,
    warmKey,
    launcherId
  })
  const { slotHeld: warmSlotHeld } = warmPreview
  const allowedExecutorIds = agentTarget?.allowedExecutorIds
  const executors = useMemo(() => {
    const choices = sourceMode ? sourceLauncher.executors : executorsForHost(config, agentHostId, detections, inventory, splitExecution ? 'host' : undefined)
    return allowedExecutorIds === undefined ? choices : choices.filter(executor => allowsAgentDerivedExecutor({ allowedExecutorIds }, executor.id))
  }, [sourceMode, sourceLauncher.executors, config?.executors, config?.hosts, detections, agentHostId, inventory, splitExecution, allowedExecutorIds])
  const detecting = sourceMode ? sourceLauncher.inventoryState === 'pending'
    : inventory?.state === 'checking' || executors.some((executor) => executor.detection?.state === 'checking')
  const savedSections = useLauncherState(state => workspace ? state.sections[workspace.id] : undefined)
  const sections = { ...DEFAULT_LAUNCHER_SECTIONS,
    terminal: presentation.surface === 'mote' || presentation.surface === 'recall' || presentation.surface === 'survey' || presentation.survey ? 'collapsed' as const : 'expanded' as const,
    ...savedSections,
    ...(focusProject && !savedSections?.terminal ? { terminal: 'collapsed' as const } : {}) }
  const persistenceIssue = useLauncherState(state => state.persistenceIssue)
  const saveSection = useLauncherState(state => state.setSection)
  const saveExecutor = useLauncherState(state => state.selectExecutor)
  const savedExecutor = useLauncherState(state => workspace ? state.executors[workspace.id] : undefined)
  const selectedExecutor = executors.find(executor => executor.id === displayedExecutorId &&
    (sourceMode || !splitExecution || (focusProject ? Boolean(executor.executorRevision) :
      agentTarget?.agentExecutor?.hostId === agentWorkspace?.hostId && agentTarget?.agentExecutor?.executorRevision === executor.executorRevision)))
  const unconfirmedAvailability = (splitExecution || agentHost?.kind === 'ssh') && (!hostExecutorInventoryMatches(inventory, agentHost) || inventory.state !== 'ready') ||
    executors.some(executorNeedsAvailabilityRetry)
  const emptyHostInventoryUnconfirmed = executors.length === 0 && (sourceMode ? sourceLauncher.inventoryState !== 'ready' :
    usesHostInventory && (!hostExecutorInventoryMatches(inventory, agentHost) || inventory?.state !== 'ready'))
  const confirmedEmptyExecutors = executors.length === 0 && !emptyHostInventoryUnconfirmed
  const retryingAvailability = useLauncherExecutorRecovery(agentHost,
    !sourceMode && motionActive && inputRegionActive && !controlNavigation && sections.agents !== 'hidden', unconfirmedAvailability, splitExecution ? 'host' : undefined)
  function setSection(section: LauncherSection, mode: LauncherSectionMode) {
    if (section === 'agents' && mode !== 'expanded' && surfaceRef.current?.contains(document.activeElement)) restoreAgentsFocus.current = mode
    if (workspace) saveSection(workspace.id, section, mode)
  }
  useLayoutEffect(() => {
    const mode = restoreAgentsFocus.current
    restoreAgentsFocus.current = null
    if (!mode || !motionActive || !surfaceRef.current || sections.agents !== mode) return
    const label = mode === 'hidden' ? 'Restore Agents' : 'Expand Agents'
    surfaceRef.current.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.focus({ preventScroll: true })
  }, [sections.agents, motionActive])
  function chooseExecutor(id: string) {
    if (sourceMode) { if (sourceExecution) useLauncherState.getState().setSourceExecution(launcherId, { ...sourceExecution, executorId: id }); return }
    if (virtualProject) {
      useLauncherState.getState().setFocusProject(launcherId, { ...focusArrangement, executorId: id })
      return
    }
    if (splitExecution) {
      const target = materializeLauncher()
      if (target) useAppStore.getState().setLauncherAgentExecutor(target, id)
      return
    }
    if (launcherRef && workspace) useAppStore.getState().setLauncherExecutionWorkspace(launcherRef, workspace.id, id)
    setManualChoice({ regionId, executorId: id, moteId })
    setExecutorId(id)
    if (workspace && !moteId) saveExecutor(workspace.id, id)
  }
  const explicitSavedExecutor = useAppStore(state => {
    const surface = tabId && regionId ? state.tabs[tabId]?.regions[regionId] : undefined
    return surface?.kind === 'launcher' ? surface.executorId : undefined
  })
  useLayoutEffect(() => {
    if (explicitSavedExecutor) setExecutorId(explicitSavedExecutor)
    else if (!manualChoice || manualChoice.regionId !== regionId || manualChoice.moteId !== moteId) {
      if (moteExecutor) setExecutorId(moteExecutor)
      else if (savedExecutor) setExecutorId(savedExecutor)
    }
  }, [workspace?.id, savedExecutor, explicitSavedExecutor, moteExecutor, moteId])

  const selectedProviderId = selectedExecutor?.providerId
  const terminalOnly = sourceMode ? sourceLauncher.selected?.terminalOnly : selectedExecutor?.terminalOnly
  const draftOptions = selectedProviderId ? optionsByProvider[selectedProviderId] ?? EMPTY_LAUNCH_OPTION_SELECTION : EMPTY_LAUNCH_OPTION_SELECTION
  const executionRuntimeId = usesHostInventory ? inventory?.result?.runtimeId : undefined
  const executorRevision = selectedExecutor?.executorRevision
  const projectMount = !sourceMode ? undefined : sourceExecution && launcherSourceMatches(sourceExecution, workspace) ? sourceExecution.target : null
  const resourceScope = JSON.stringify([launcherId, workspace?.id, workspace?.hostId, workspace?.path, effectiveWorkspacePath, executionTopicDirectory, projectMount])
  const skillTopicId = !sourceMode && !splitExecution && workspace?.id === SCRATCH_WORKSPACE_ID ? focusLocation?.topicId ?? topicId : undefined
  const toolsScope = JSON.stringify([resourceScope, skillTopicId, selectedProviderId,
    displayedExecutorId, executorRevision, executionRuntimeId, sourceExecution])
  useEffect(() => { setFileReferencesScope(null) }, [resourceScope, motionActive])
  const feedback = useComposerFeedback(toolsScope)
  const readLaunchSkills = useCallback(async () => {
    if (!displayedExecutorId || !selectedProviderId) throw Error('Choose the original Agent execution target to read Skills.')
    if (sourceMode) return sourceLauncher.readSkills(displayedExecutorId, selectedProviderId, executorRevision)
    if (!agentWorkspace) throw Error('The original Agent execution workspace is unavailable.')
    if (!effectiveWorkspacePath && (skillTopicId || destination && !splitExecution)) throw Error('The original project or Topic directory is unconfirmed. Refresh this location to read its Skills.')
    return api.ui.listWorkspaceSkills(agentWorkspace.id, { hostId: agentWorkspace.hostId, workspacePath: agentWorkspace.path,
      ...(skillTopicId && effectiveWorkspacePath ? { topic: { id: skillTopicId, expectedDirectoryPath: effectiveWorkspacePath } } : {}),
      executorId: displayedExecutorId, providerId: selectedProviderId, ...(executorRevision ? { executorRevision } : {}),
      ...(executionRuntimeId ? { expectedRuntimeId: executionRuntimeId } : {}) })
  }, [agentWorkspace, skillTopicId, destination, splitExecution, effectiveWorkspacePath, displayedExecutorId, selectedProviderId, executorRevision, executionRuntimeId, sourceMode, sourceLauncher.readSkills])
  const completion = useComposerCandidates({ scope: toolsScope, active: !pendingProject && motionActive && sections.agents === 'expanded' && busyKind === null, config, resourceWorkspace: composerResourceWorkspace, runtimeWorkspace: agentWorkspace, resourceDirectory: executionTopicDirectory,
    originalSkills: readLaunchSkills, projectMount,
    providerId: selectedProviderId, commands: sourceMode ? undefined : providerCatalog?.find(entry => entry.id === selectedProviderId)?.composer?.commands, insertion: insertionRef })
  const onCompletionQuery = completion.onCompletionQuery
  const launchOptions = useMemo(
    () => sourceMode ? sourceLauncher.selected?.launchOptions ?? [] : executorLaunchOptions(
      providerCatalog?.find((entry) => entry.id === selectedProviderId)?.launchOptions ?? [], terminalOnly),
    [sourceMode, sourceLauncher.selected, providerCatalog, selectedProviderId, terminalOnly]
  )
  const launchOptionSelection = useMemo(() => {
    if (executorAllowsInteraction(launchOptions, draftOptions.interaction, terminalOnly)) return draftOptions
    const { interaction: _interaction, ...options } = draftOptions
    return options
  }, [draftOptions, launchOptions, terminalOnly])
  // Each Provider keeps its own explicit choices. Changing the target closes the disclosure,
  // while returning to the original Provider restores its unsent selection.
  useEffect(() => {
    setOptionsExpanded(false)
  }, [selectedProviderId])

  useEffect(() => {
    // Acquisition is idempotent for this Launcher. Retaining its original candidate
    // also keeps an unknown request from being retried by ordinary rendering.
    if (autoWarmTerminal && projectTools.warmTerminal && workspace && effectiveWorkspacePath && visible && presentationActive && inputRegionActive && !controlNavigation && sections.terminal === 'expanded') {
      prewarmTerminal(workspace.id, launcherId, effectiveWorkspacePath)
    }
  }, [prewarmTerminal, autoWarmTerminal, projectTools.warmTerminal, visible, presentationActive, inputRegionActive, controlNavigation, workspace?.id, launcherId, effectiveWorkspacePath, warmSlotHeld, warmTerminal?.session?.id, warmKey, sections.terminal])

  useEffect(() => {
    if (!autoWarmTerminal || !projectTools.warmTerminal || !workspace || !effectiveWorkspacePath || !visible || !presentationActive || sections.terminal !== 'expanded') return
    // Losing input focus leaves the visible preview intact. Only removing its
    // presentation makes this still-unused candidate available to another Launcher.
    return () => releaseWarmTerminal(workspace.id, launcherId, effectiveWorkspacePath)
  }, [releaseWarmTerminal, autoWarmTerminal, projectTools.warmTerminal, workspace?.id, effectiveWorkspacePath, warmKey, launcherId, visible, presentationActive, sections.terminal])

  useEffect(() => {
    if (sourceMode || sections.agents === 'hidden') return
    if (!agentHostId || (splitExecution || agentHost?.kind === 'ssh' ? hostExecutorInventoryMatches(inventory, agentHost) : executors.every((executor) => executor.detection))) return
    if (!visible || !presentationActive || !inputRegionActive || controlNavigation) return
    void checkAgents(agentHostId)
  }, [executors, inventory, agentHost, detectExecutors, visible, presentationActive, inputRegionActive, controlNavigation, agentHostId, splitExecution, sourceMode, sections.agents])

  useEffect(() => {
    if (sourceMode) return
    if (virtualProject) {
      const fallback = defaultExecutorChoice(executors, splitExecution ? undefined : savedExecutor)
      if (fallback) setExecutorId(fallback.id)
      return
    }
    if (splitExecution) {
      const fallback = defaultExecutorChoice(executors)
      if (!agentTarget?.agentExecutor && fallback && launcherRef) chooseExecutor(fallback.id)
      return
    }
    if (moteId && (explicitSavedExecutor || moteExecutor || manualChoice?.moteId === moteId)) return
    // Never replace an explicit choice because a different command is available.
    if (explicitSavedExecutor || explicitExecutorChoice || executors.some(item => item.id === executorId && item.detection?.state !== 'missing')) return
    const fallback = defaultExecutorChoice(executors, savedExecutor)
    if (fallback) setExecutorId(fallback.id)
  }, [executorId, executors, explicitExecutorChoice, savedExecutor, moteId, explicitSavedExecutor, moteExecutor, manualChoice, splitExecution, sourceMode, agentTarget?.agentExecutor, virtualProject])

  type RecordLauncher = (target: NonNullable<typeof launcherRef>) => void
  async function run<T>(kind: 'agent' | 'terminal' | 'browser' | 'note', action: (record: RecordLauncher) => Promise<T>): Promise<void> {
    const owner = operationKey
    if (activeOperation.current === owner) return
    // Another task may take the Focus shortcut before this attempt replies.
    let failed = launcherRef
    activeOperation.current = owner
    setBusy({ kind, key: owner })
    setError(null)
    try {
      await action(target => { failed = target })
    } catch (cause) {
      if (kind === 'agent' && failed) {
        const state = useAppStore.getState()
        if (state.tabs[failed.tabId]?.regions[failed.regionId]?.kind !== 'launcher') return
        const context = { kind: 'indeterminate' as const, lifecycle: { step: 'launch' as const, regionId: failed.regionId, tabId: failed.tabId } }
        if (lifecycleNotification(state.notificationEvents, { regionId: failed.regionId })?.id !== notificationEventIdentity(presentError(cause), context)) {
          state.reportError(cause, context)
        }
      } else setError(presentError(cause))
    } finally {
      if (activeOperation.current === owner) activeOperation.current = null
      setBusy(current => current?.key === owner ? null : current)
    }
  }

  const dialogDocument = useWorkbenchWindowDocument() ?? undefined
  const attachmentFileResource = projectMount === null || !locationConfirmed ? null : undefined
  const attachmentResourceProps = attachmentFileResource === undefined ? {} : { fileResource: attachmentFileResource }
  const attachments = useComposerAttachments({ scope: toolsScope, hostId: workspace?.hostId, workspacePath: effectiveWorkspacePath ?? undefined, defaultPath: effectiveWorkspacePath ?? undefined,
    logicalDirectory: executionTopicDirectory, referenceWorkspacePath: effectiveWorkspacePath ?? undefined, ...attachmentResourceProps,
    disabled: Boolean(pendingProject), insertion: insertionRef, feedback, document: dialogDocument, shortcutActive: !pendingProject && visible && presentationActive && sections.agents === 'expanded',
    onRemoteFiles: () => setFileReferencesScope(resourceScope) })

  // 「现在能不能启动」判一次，主按钮的 disabled 与 Cmd/Ctrl+Enter 那条路共用它。手抄两份时两条路会对
  // 同一概念判得不一样，症状是按钮灰着而键盘照旧发车（或反过来）。
  const launchInputReady = originalInputReady || Boolean(regionId && !sourceMode && !focusProject &&
    (splitExecution ? agentTarget?.agentExecutor : explicitSavedExecutor))
  const [choosing, setChoosing] = useState(false)
  const canLaunchDraft = launcherCanLaunch({
    hasWorkspace: locationConfirmed && (sourceMode ? Boolean(sourceExecution && (sourceExecution.kind !== 'source-coordinator' || launcherRef || destination || ordinaryEmptyGroup) &&
      launcherSourceMatches(sourceExecution, workspace) && sourceLauncher.ready && !sourceSelectionIssue) : Boolean(workspace && effectiveWorkspacePath &&
        agentWorkspace && (!splitExecution || splitWorkspaceSupported))),
    busy: !launchInputReady || choosing || busyKind !== null || executionPreparing || attachments.preparingImage,
    selectedExecutor
  })
  const launchLabel = retainedSourceRequests.inputs.length ? 'Launch new task' : 'Launch'
  // 启动这一件事也只写一次：按钮的 onClick 与键盘那条路调的是同一个函数。抄两遍时任何一处漏掉
  // launchOptionSelection 或那两个名字，就变成「用鼠标点带着精调启动、用键盘发就丢掉精调」。
  function launchFromLauncher(): void {
    if (!canLaunchDraft || pendingProject) return
    void run('agent', async record => {
      if (agentTarget?.inboxTopicId && (!inboxSurface || !workspace))
        throw new Error('Return to the original Inbox Launcher to retry this draft.')
      if (focusProject && sourceMode && sourceExecution?.kind !== 'source-coordinator') {
        assertLauncherLocation()
        return launchAtSource(sourceSlot)
      }
      const target = materializeLauncher(record)
      if (!target) return
      if (sourceMode) return launchAtSource(sourceSlot ?? { kind: 'region', ...target })
      if (workspace && (inbox || agentTarget?.inboxTopicId))
        await prepareInboxAgent(workspace, tabGroupId, target, names.tabName.trim() || names.agentName.trim())
      await launchAgent(
        displayedExecutorId,
        expandSemanticReferences(prompt),
        tabGroupId,
        target,
        launchOptionSelection,
        // trim 后为空即不传：空白不该变成一个 "launch" 档的名字，也绝不阻塞启动。
        { agentName: names.agentName.trim() || undefined, tabName: names.tabName.trim() || undefined },
        undefined, undefined, undefined, focusProject ? { launcherId, prompt, names, optionsByProvider } : undefined
      )
    })
  }

  async function launchAtSource(slot: MountedAgentOpenInput['slot'] | undefined) {
    if (pendingProject || !slot || !workspace || !sourceExecution || !launcherSourceMatches(sourceExecution, workspace)) {
      throw Error('The original project or launch destination changed. Your draft is kept.')
    }
    const selected = sourceLauncher.selected
    if (!selected || selected.executorId !== displayedExecutorId) throw Error('Review the selected Agent configuration. Your input is retained.')
    const state = useAppStore.getState()
    const tab = slot.kind === 'region' ? state.tabs[slot.tabId] : undefined
    const zoneId = tab?.source ? undefined : destination?.zoneId ?? tab?.space?.zoneId
    const directoryTopicId = zoneId ? state.spaceZoneBindings[zoneId]?.resource?.projectTopic?.topicId : undefined
    const source = await sourceLauncherDestination(sourceExecution, workspace, zoneId, directoryTopicId)
    const assertLocation = () => {
      if (slot.kind === 'new-work') return assertLauncherLocation()
      const current = useAppStore.getState(), live = current.tabs[slot.tabId]
      if (!live || live.regions[slot.regionId]?.kind !== 'launcher' || live.regions[slot.regionId] !== tab?.regions[slot.regionId] ||
        zoneId && (live.space?.zoneId !== zoneId || current.spaceZoneBindings[zoneId]?.resource?.projectTopic?.topicId !== directoryTopicId))
        throw Error('The original Launcher or Zone changed during preparation. Check this location before retrying.')
    }
    assertLocation()
    if (source.kind === 'source-coordinator') {
      if (slot.kind !== 'region') throw Error('Choose the original Coordinator work area. Your draft is kept.')
      return await useAppStore.getState().launchAgent(selected.executorId, expandSemanticReferences(prompt), tabGroupId, slot,
        { ...launchOptionSelection }, { ...names }, undefined, undefined, { selection: source, executor: selected },
        focusProject ? { launcherId, prompt, names, optionsByProvider } : undefined)
    }
    const note = slot.kind === 'region' ? useAppStore.getState().agentComposerNotes[slot.regionId] : undefined
    const sourceInput = await newSourceAgentInput(source.target, source.agentTarget)
    assertLocation()
    await sendSourceLauncherRequest({ kind: 'agent-open', target: source.target, ...(sourceInput.issue ? { issue: sourceInput.issue } : {}),
      slot: slot.kind === 'region' ? slot : { ...slot, zoneId: source.target.zoneId }, submitted: false, origin: { kind: 'ordinary-launcher', launcherId: slot.kind === 'region'
        ? warmLauncherId({ tabGroupId, regionId: slot.regionId }) : launcherId, project: source.project, names: { ...names } },
      request: { operationId: crypto.randomUUID(), content: { kind: 'new-agent', executorId: selected.executorId, executorRevision: selected.configRevision, agentTarget: source.agentTarget,
        ...sourceInput.fields, prompt: expandSemanticReferences(prompt), launchOptions: { ...launchOptionSelection },
        ...(note === undefined ? {} : { agentMuxNote: note }) },
        destination: { spaceId: source.target.reference.spaceId, zoneId: source.target.zoneId, newTab: true }, focus: false } }, false, assertLocation)
  }

  function assertLauncherLocation() {
    if (creationTarget) {
      const state = useAppStore.getState()
      const current = emptyLauncherLocation(state, creationTarget.workspaceId, creationTarget.zoneId)
      if (!emptyLocation || !current || !shallow({ ...current, name: undefined }, { ...emptyLocation, name: undefined }) ||
        !workbenchDisplayGroupMatches(state.layouts[creationTarget.displayWorkspaceId], tabGroupId)) {
        throw new Error('The original Zone or directory changed. Reopen this location to review the retained draft.')
      }
    }
    if (focusProject && (!focusProject.current() || !focusProject.valid())) {
      throw new Error('The original project or Group could not be confirmed. Return to its project heading and check the target again. Your draft is kept.')
    }
  }

  function materializeLauncher(record?: RecordLauncher, arrangement?: LauncherExecutionSelection) {
    if (pendingProject) return
    if (launcherRef) return launcherRef
    if (!workspace) return undefined
    assertLauncherLocation()
    const store = useAppStore.getState()
    const requestedTopic = focusLocation?.topicId ?? topicId
    const createdId = store.openLauncher({ workspaceId: workspace.id,
      ...(requestedTopic ? { topicId: requestedTopic } : {}),
      ...(focusLocation?.directoryTopic ? { targetSpaceId: focusLocation.directoryTopic.spaceId } : {}),
      ...(destination ? { displayWorkspaceId: destination.displayWorkspaceId, zoneId: destination.zoneId } : {}), tabGroupId,
      reveal: !focusProject && Boolean((creationTarget || arrangement) && !projection),
      ...(arrangement ? { initialExecution: arrangement } : focusProject && !sourceMode && splitExecution ? { initialExecution: { resourceWorkspaceId: workspace.id, agentWorkspaceId: explicitAgentWorkspaceId } } : {}),
      initialInputs: { prompt, names, optionsByProvider, sourceLauncherId: launcherId,
        ...(focusProject ? { focusOrigin: focusLaunchOrigin(focusProject.spaceIds, focusProject.target) } : {}) } })
    const created = createdId ? useAppStore.getState().tabs[createdId] : undefined
    if (!created) {
      if (focusProject) throw new Error('This Launcher could not be placed in its original Group. Your draft is kept.')
      return undefined
    }
    const target = { tabId: created.id, regionId: created.layout.activeRegionId }
    record?.(target)
    if (focusProject) {
      const reference = { displayWorkspaceId: focusProject.target.displayWorkspaceId, groupId: tabGroupId, ...target }
      const { claimed: _previous, ...preferences } = focusArrangement ?? {}
      useLauncherState.getState().setFocusProject(launcherId, { ...preferences, placement: reference,
        ...(record ? { claimed: { prompt: true, names: true, optionsByProvider: true } } : {}) })
      if (!sourceMode && selectedExecutor) {
        if (splitExecution) store.setLauncherAgentExecutor(target, selectedExecutor.id)
        else store.setLauncherExecutionWorkspace(target, workspace.id, selectedExecutor.id)
      }
      focusProject.onMaterialized(reference)
    }
    if (projection) projection.onSelect({ displayWorkspaceId: creationTarget?.displayWorkspaceId ?? workspace.id,
      groupId: tabGroupId, ...target })
    return target
  }

  function getTakeoverOrigin() {
    const target = materializeLauncher()
    if (pendingProject || !target || !workspace) return undefined
    const displayWorkspaceId = focusProject?.target.displayWorkspaceId ?? projection?.displayWorkspaceId ?? creationTarget?.displayWorkspaceId ??
      workbenchTabDisplayWorkspaceId(useAppStore.getState().layouts, target.tabId, tabGroupId)
    return displayWorkspaceId ? { workspaceId: displayWorkspaceId, tabGroupId, ...target } : undefined
  }

  function chooseArrangement(selection: LauncherExecutionSelection): boolean {
    if (pendingProject || busyKind || !workspace) return false
    try {
      if (sourceValue !== undefined && !sourceExecution) throw Error('The original arrangement is unreadable. Its complete input is retained; no replacement has been applied.')
      if (selection.source) {
        if (selection.resourceWorkspaceId !== workspace.id || !launcherSourceMatches(selection.source, workspace)) throw Error('The original Source selection belongs to another project. Your draft is kept.')
        return useLauncherState.getState().setSourceExecution(launcherId, selection.source)
      }
      if (focusProject) {
        assertLauncherLocation()
        if (selection.resourceWorkspaceId !== workspace.id) throw Error('Choose this project’s original Launcher. Your draft is kept.')
        const owner = useLauncherState.getState()
        const saved = owner.setFocusProject(launcherId, { ...focusArrangement, agentWorkspaceId: selection.agentWorkspaceId,
          ...(focusArrangement?.agentWorkspaceId === selection.agentWorkspaceId ? {} : { executorId: '' }) })
        if (!saved) return false
        return owner.setSourceExecution(launcherId, undefined)
      }
      const state = useAppStore.getState()
      if (launcherRef) {
        const displayWorkspaceId = projection?.displayWorkspaceId ?? workbenchTabDisplayWorkspaceId(state.layouts, launcherRef.tabId, tabGroupId)
        if (!displayWorkspaceId) throw new Error('The original Launcher location is still restoring. Your draft is kept.')
        const result = state.selectLauncherExecution({ ...launcherRef, displayWorkspaceId, groupId: tabGroupId }, selection, { navigateProject: false, reveal: !projection })
        if (projection) projection.onSelect(result)
      } else {
        const created = materializeLauncher(undefined, selection)
        if (!created) return false
        if (sourceExecution) useLauncherState.getState().setSourceExecution(warmLauncherId({ tabGroupId, regionId: created.regionId }), undefined)
      }
      useLauncherState.getState().setSourceExecution(launcherId, undefined)
      return true
    } catch (cause) { setError(presentError(cause)); return false }
  }

  const sourceSupportIssue = sourceSelectionIssue ?? sourceLauncher.issue ?? (sourceMode ? !sourceExecution || !launcherSourceMatches(sourceExecution, workspace)
    ? 'The original project is unconfirmed. Your complete draft is kept; review Agent location.'
    : !sourceLauncher.description ? 'Reading this project device’s launch support…' : !(sourceExecution.kind === 'source-coordinator' ? sourceLauncher.description.contracts.externalAssociation : sourceLauncher.description.contracts.ordinaryLaunch)
      ? `Update AgentMux Core on ${host?.label ?? 'this project device'} before launching this arrangement. The current Core cannot retain its complete launch fields.`
      : !sourceLauncher.selected ? undefined : !sourceLauncher.selected.creationContract
        ? 'This Agent device has not confirmed support for complete launch fields. Review it through the project device; your draft is kept.' : undefined : undefined)

  const compact = regionHeight !== null && regionHeight < 520
  const unconfirmedConfigurations = <ServiceWindowNotice disclosure={{ scope: launcherId, id: 'agent-inventory',
    cause: sourceMode ? sourceLauncher.inventoryIssue ?? sourceLauncher.inventoryState : inventory?.detail ?? inventory?.state ?? 'unconfirmed', visible: motionActive }} notice={{ kind: 'indeterminate', notice: {
    step: sourceMode && executors.length > 0 ? 'Some checks failed. Last results kept.' : 'Agent configurations are unconfirmed',
    mode: sourceMode ? `${sourceLauncher.inventoryIssue ?? (sourceLauncher.inventoryState === 'pending'
      ? 'Reading the original Agent device configurations.' : 'The original Agent configuration list is unconfirmed.')} Your draft and saved selection are kept.`
      : `${agentHost?.label ?? agentWorkspace?.hostId ?? 'Agent environment'}: ${inventory?.detail ?? (inventory?.state === 'checking' ? 'Reading the original Host configuration.' : 'The original Host inventory has not been confirmed.')} Your draft and saved selection are kept.`,
    restore: sourceMode ? 'Check the original Agent device again to read its configurations.'
      : agentHostId ? 'Check this Host again to read its configurations, or choose another Agent environment.' : 'Choose the registered Agent environment to read its configurations.'
  } }} actions={sourceMode || agentHostId ? <Button type="button" disabled={detecting}
    onClick={() => sourceMode ? sourceLauncher.refresh() : agentHostId && void checkAgents(agentHostId)}>{detecting ? 'Checking…' : 'Check again'}</Button> : undefined} />

  const useAgentField = compact
  const deviceName = sourceExecution?.kind === 'source-coordinator' ? config?.hosts.find(h => h.id === sourceExecution.coordinator.hostId)?.label
    : sourceExecution && sourceExecution.agentTarget.runtimeId === sourceExecution.target.reference.runtimeId ? projectDeviceName ?? host?.label : sourceExecution?.agentTarget.hostId
  const checkedExecutor = sourceMode ? sourceLauncher.selected : undefined
  const executorPicker = pendingProject && !agentHost ? null : allowedExecutorIds && confirmedEmptyExecutors
    ? <p role="status">No allowed Executor is configured on this Host. Review the Derived Action’s range or choose another Agent location.</p>
    : <AgentExecutorPicker executors={executors} selected={selectedExecutor?.id ?? null}
    {...(useAgentField ? { presentation: 'field' as const, appearance: 'compact' as const, label: 'Agent configuration', unsetLabel: 'Choose Agent' } : { presentation: 'catalog' as const })}
    disabled={pendingRead} active={visible && presentationActive} onSelect={chooseExecutor}
    onConfigure={usesHostInventory && agentHostId && settings ? () => settings.openHostExecutors
      ? settings.openHostExecutors(agentHostId) : settings.openHost(agentHostId) : undefined} />
  return (
    <SurfaceState ref={surfaceRef} className="launch-surface" data-agent-section={sections.agents} data-motion-active={motionActive}
      data-density={compact ? 'compact' : 'normal'} data-short={regionHeight !== null && regionHeight < 240 || undefined}
      style={{ '--launcher-hero': `url("${launcherHero}")`, ...(regionHeight === null ? {} : { '--launcher-region-height': `${regionHeight}px` }) } as CSSProperties} body={<>
      <LauncherEnvironment pendingProject={pendingProject} inboxName={inboxName} workspace={location} projectDeviceName={projectDeviceName} host={host} check={hostCheck} displayPath={displayPath}
        executionControl={workspace && sections.agents === 'expanded' ? <LauncherAgentDevice key={launcherId} projectDeviceName={projectDeviceName} hosts={config?.hosts ?? []} workspace={workspace} agentWorkspace={agentWorkspace}
          explicitAgentWorkspaceId={explicitAgentWorkspaceId} sourceExecution={sourceExecution} disabled={busyKind !== null} active={motionActive}
          onSelect={chooseArrangement} onPreparingChange={setExecutionPreparing}
          onEditArrangement={settings ? () => settings.open('remote-execution') : undefined} /> : undefined} />
      {!locationConfirmed ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
        step: 'The original project location is unconfirmed',
        mode: 'Your draft is kept. Confirm the original location before launching here.',
        restore: 'Check the project locations again or choose a confirmed location.'
      } }} actions={focusProject ? focusProject.checkLocations : <Button type="button" onClick={() => {
        const state = useAppStore.getState()
        void state.refreshSpatialState().catch(state.reportError)
        if (workspace?.id === SCRATCH_WORKSPACE_ID) void state.refreshScratchTopics(workspace.id, true)
      }}>Check project locations</Button>} /> : null}
      {regionId ? operationHosts.map(hostId => <AgentOperationFeedback key={hostId} compact subject={{ hostId, regionId }} />) : null}


      {sourceMode && sourceSupportIssue ? <ServiceWindowNotice disclosure={{ scope: launcherId, id: 'launch-support', cause: sourceSupportIssue, visible: motionActive }}
        notice={{ kind: 'indeterminate', notice: { step: 'Launch support unconfirmed', mode: sourceSupportIssue,
          restore: 'Check this original project device again. Your complete task draft is kept.' } }}
        actions={<><Button type="button" disabled={detecting} onClick={sourceLauncher.refresh}>Check Source</Button>
          {settings && workspace ? <Button type="button" onClick={() => settings.openHost(workspace.hostId)}>Project device settings</Button> : null}</>} /> : null}
      {retainedSourceRequests.inputs.map(input => <SourceLauncherRequest key={`${mountedAgentOpenKey(input.target, input.slot)}:${input.request.operationId}`} input={input} busy={busyKind !== null} active={motionActive && !moteId}
        onNewTab={tabWorkspaceId && tabId && !virtualProject && !moteId && !projection ? () => {
          const store = useAppStore.getState()
          if (isOriginalSourceWorkspaceProjection(tabWorkspaceId)) store.openOriginalSpaceLauncher(tabWorkspaceId, tabGroupId)
          else store.openLauncher({ workspaceId: tabWorkspaceId, tabGroupId, reveal: true })
        } : undefined}
        newTaskLabel={canLaunchDraft ? checkedExecutor?.label : undefined}
        onContinue={original => { void run('agent', () => sendSourceLauncherRequest(original, original.submitted)) }} />)}
      {retainedSourceRequests.issue ? <p role="status">{retainedSourceRequests.issue}</p> : null}
      <SourceCoordinatorRequests active={motionActive && !moteId} origin={{ launcherId }} />
      {splitExecution && !splitWorkspaceSupported ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
        step: splitProjectUnsupported ? 'Separate tools need project folders' : 'Original Agent location is unconfirmed',
        mode: 'Your original project, Agent selection and task are kept. No request has been sent.',
        restore: splitProjectUnsupported ? 'Choose project folders in Remote work to prepare separate tools.'
          : 'Open Agent location to confirm or explicitly change the Agent device. Your project stays here.'
      } }} /> : null}
      {splitExecution && agentTarget?.agentExecutor && !selectedExecutor && inventory?.state === 'ready' ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
        step: 'Choose the current Agent configuration', mode: 'The saved Agent configuration does not match this Host revision. Your original selection and draft are retained.',
        restore: 'Select an Agent from this Host before launching.'
      } }} /> : null}
      {primaryBotUnconfirmed ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
        step: 'Primary Mote Agent is unconfirmed',
        mode: 'Your request has not been sent. The same Mote, Region and complete draft are kept.',
        restore: explicitExecutorChoice && selectedExecutor ? `You chose ${selectedExecutor.label}. Launch here sends the preserved request with this Agent.`
          : 'Choose an Agent explicitly, then Launch here; or wait for the original bot facts to recover.'
      } }} /> : null}

      {topicPreparation || (confirmedEmptyExecutors && prompt && sections.agents !== 'expanded') ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
        step: topicPreparation ? 'Mote Topic preparation is unconfirmed' : 'No Agent Executor is configured',
        mode: `${confirmedEmptyExecutors ? 'No Agent Executor is configured. ' : ''}Your request has not been sent. ${topicPreparation ? 'The same Topic, Region and complete draft are kept.' : 'The same Region and complete draft are kept.'}`,
        restore: confirmedEmptyExecutors ? 'Add an Agent in Settings, then Launch agent here with the preserved request.' : 'Launch agent here to retry preparation for this same Topic, then send the preserved request.'
      } }} /> : null}
      {persistenceIssue ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: { step: !originalInputReady ? 'Saved Launcher input is unconfirmed' : 'Launcher preferences could not be saved', mode: persistenceIssue, restore: !originalInputReady ? 'Retry reading the saved input. Current edits remain here.' : 'Restore local storage access, then change a section or edit the draft to retry saving.' } }}
        actions={<>{settings ? <Button type="button" onClick={() => settings.open('diagnostics-recovery')}>Open Diagnostics &amp; recovery</Button> : null}
          {!originalInputReady ? <Button type="button" onClick={() => { void initializeLauncherState().catch(() => {}) }}>Retry saved input</Button> : null}</>} /> : null}

      {sections.agents !== 'hidden' ? <div className="launcher-agents-head">
        {sections.agents === 'collapsed' ? <button type="button" className="launcher-agent-entry" aria-label="Expand Agents" onClick={() => setSection('agents', 'expanded')}>
          <AgentAvatar executorId={displayedExecutorId} providerId={selectedProviderId} label={selectedExecutor?.label ?? 'Choose Agent'} size={17} /><span><strong>{selectedExecutor?.label ?? 'Choose Agent'}</strong><small title={promptDisplayText}>{prompt ? promptDisplayText.split('\n')[0] : 'Start a task'}</small></span><ThemeNavigationDisclosureIcon size={14} />
        </button> : <span className="launcher-agents-head__identity">{useAgentField && executors.length ? executorPicker : <strong>Agent</strong>}</span>}
        {!pendingProject ? <span className="launcher-section-actions">
          {sections.agents === 'collapsed' ? <LauncherResumePicker getTakeoverOrigin={getTakeoverOrigin} workspace={workspace} originalTarget={splitExecution || sourceMode} disabled={busyKind !== null} /> : null}
          <IconButton type="button" aria-label="Refresh agents on this device" title="Refresh agents on this device" disabled={!agentWorkspace || detecting} onClick={() => agentWorkspace && void checkAgents(agentWorkspace.hostId)}>{detecting ? <ThemeStatusLoadingIcon size={13} animation="spin" /> : <ThemeActionRefreshIcon size={13} />}</IconButton>
          {sections.agents === 'expanded' ? <IconButton type="button" aria-label="Collapse Agents" title="Collapse" onClick={() => setSection('agents', 'collapsed')}><ThemeActionCollapseIcon size={13} /></IconButton> : null}
          <IconButton type="button" aria-label="Close Agents" title="Close Agents" onClick={() => setSection('agents', 'hidden')}><ThemeActionCloseIcon size={13} /></IconButton>
        </span> : null}
      </div> : null}

      {sections.agents === 'expanded' ? <>
        {moteId && displayedExecutorId && !executors.some(item => item.id === displayedExecutorId) ? <div className="launcher-error" role="status">Saved Agent {displayedExecutorId} is unavailable. Choose another Agent or edit this Mote’s quick mode.</div> : null}
        {sourceMode && sourceLauncher.inventoryIssue && !emptyHostInventoryUnconfirmed ? unconfirmedConfigurations : null}
        {emptyHostInventoryUnconfirmed ? unconfirmedConfigurations : sourceMode && confirmedEmptyExecutors
          ? <div className="agent-catalog__empty">No Agent is configured on the original Agent device. Refresh its configurations after adding an Agent there.</div>
          : useAgentField ? null : <div className="launcher-agent-catalog" key={agentHostId ?? 'none'} data-host-id={agentHostId}>{executorPicker}</div>}

        {checkedExecutor && !sourceSupportIssue ? <SourceAvailability executor={checkedExecutor} device={deviceName}
          checking={sourceLauncher.checking} alternatives={sourceLauncher.hasAlternative} onCheck={sourceLauncher.checkAgain} /> : null}
      </> : null}
      {sourceMode ? null : emptyHostInventoryUnconfirmed && sections.agents !== 'hidden' ? sections.agents === 'expanded' ? null : unconfirmedConfigurations : (splitExecution || agentHost?.kind === 'ssh') && inventory && inventory.state !== 'ready' && sections.agents !== 'hidden' ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
        step: inventory.state === 'checking' ? 'Checking agents on this host' : 'Host Executor discovery failed', mode: `${agentHost?.label ?? agentWorkspace?.hostId}: ${inventory.detail ?? 'Current inventory is unknown.'} Previously read configurations remain selectable.`,
        restore: inventory.state === 'checking' ? 'Checking this host. Existing configurations remain selectable.'
          : retryingAvailability ? 'Rechecking automatically. You can keep writing or check again now.'
            : 'Check again to refresh this host. Existing configurations and your draft are kept.'
      } }} actions={<Button type="button" disabled={inventory.state === 'checking'}
        onClick={() => { if (agentHostId) void checkAgents(agentHostId) }}>{inventory.state === 'checking' ? 'Checking…' : 'Check again'}</Button>} /> : !pendingProject && sections.agents !== 'hidden' ? <LauncherAvailabilityNotice executor={selectedExecutor}
        checking={selectedExecutor?.detection?.state === 'checking'} retrying={retryingAvailability} onCheck={() => { if (agentWorkspace) void checkAgents(agentWorkspace.hostId) }} /> : null}
      {sections.agents === 'expanded' ? <>
        <div className="launcher-composer composer" onFocusCapture={attachments.claimScreenshotTarget}><ComposerCompletionEditor completionFooter={launcherActions} onChoiceBlockedChange={setChoosing} completionScope={completion.scope} completionConfig={completion.completionConfig} commands={completion.commands} skills={completion.skills}
          collapseLongPastes={config?.messageToolCollapseLongPastes !== false}
          references={completion.references} materials={completion.materials} promptKeywords={completion.promptKeywords} onCompletionQuery={onCompletionQuery}
          completionFeedback={completion.completionFeedback} active={visible && presentationActive} aria-label={sourceMode ? 'Original Space task draft' : 'Agent prompt'} disabled={pendingRead} readPastedImage={api.ui.readPastedImage} insertionRef={insertionRef}
          onPasteImage={attachments.pasteImage} onDropFiles={attachments.dropFiles} preparingImage={attachments.preparingImage}
          autoFocus={visible && presentationActive && inputRegionActive && !controlNavigation && shouldFocusLauncherPrompt} value={prompt} onValueChange={setPrompt}
          onKeyDown={event => {
            if (!launcherSubmitShortcut(event, isMacPlatform())) return
            event.preventDefault()
            if (!event.repeat) launchFromLauncher()
          }}
          placeholder="What would you like to work on?" /></div>
        <div className="composer__toolbar launcher-tools" onFocusCapture={attachments.claimScreenshotTarget}><div>
          <AgentComposerTools key={completion.scope} completionConfig={completion.completionConfig} active={visible && presentationActive} layoutControl={false} disabled={busyKind !== null || !workspace}
            materialPicker={{ context: completion.materialContext, onPick: completion.insertCandidate }} commands={completion.commands} skillDirectory={completion.skillDirectory} loadSkills={completion.loadSkills}
            onChooseSkill={skill => completion.insertCandidate(skillComposerSuggestion(skill))}
            onCommand={(_command, candidate) => completion.insertCandidate(candidate)}
            referenceTools={<ComposerReferenceTool disabled={busyKind !== null || !workspace} onSelect={() => { void attachments.chooseFiles() }} label="Reference files for the Agent" />}
            {...(host?.kind === 'local' && workspace ? { onCapture: attachments.capture } : {})} runAction={feedback.run} />
        </div><LaunchRefine options={launchOptions} selection={launchOptionSelection} expanded={optionsExpanded} active={motionActive}
          onToggle={() => setOptionsExpanded(value => !value)} disabled={pendingRead || busyKind !== null} names={names} onNameChange={setName}
          onReset={() => { if (selectedProviderId) for (const optionId of Object.keys(launchOptionSelection)) selectOption(selectedProviderId, optionId, null) }}
          onSelect={(optionId, choiceId) => { if (selectedProviderId) selectOption(selectedProviderId, optionId, choiceId) }} /></div>
        <ComposerFeedback failure={feedback.failure} onDismiss={feedback.dismiss} />
      </> : null}
      {sections.agents === 'expanded' ? <div ref={launcherActions} className="launch-surface__footer">
        {pendingProject ? null : !projectTools.mote ? <div className="launcher-mote launcher-mote--unavailable">
          <button className="launcher-mote__create" type="button" disabled>Mote</button>
          <small>Open on the project device</small>
        </div> : <LauncherMoteAction workspace={location} prompt={prompt} sourceTabId={tabId} sourceRegionId={regionId}
          {...(destination ? { assertSource: assertLauncherLocation } : {})}
          disabled={!originalInputReady || choosing || busyKind !== null || !workspace || attachments.preparingImage && Boolean(prompt.trim())} />}
        <div className="launcher-primary-actions">{!pendingProject ? <LauncherResumePicker getTakeoverOrigin={getTakeoverOrigin} workspace={workspace} originalTarget={splitExecution || sourceMode} disabled={busyKind !== null} /> : null}
          <button className="primary-button launcher-launch-button" title={`${launchLabel} · ${isMacPlatform() ? '⌘' : 'Ctrl+'}Enter`} disabled={!canLaunchDraft} onClick={launchFromLauncher}>{busyKind === 'agent' ? <ThemeStatusLoadingIcon size={15} animation="spin" /> : <ThemeActionStartIcon size={15} />}{busyKind === 'agent' ? 'Launching…' : executionPreparing ? 'Review arrangement…' : !launchInputReady && !persistenceIssue ? 'Reading saved input…' : launchLabel}</button>
        </div>
      </div> : null}
      {fileReferencesScope === resourceScope && workspace && motionActive ? <ComposerFileReferences key={resourceScope} workspace={workspace} initialDirectory={executionTopicDirectory} mount={projectMount} hostLabel={projectDeviceName ?? host?.label}
        onSelect={path => { void attachments.referencePaths([path]) }} onClose={() => setFileReferencesScope(null)} /> : null}
      {regionId ? <AgentLifecycleFeedback owner={{ regionId }} visible={visible} busy={busyKind !== null} retry={launchFromLauncher} /> : null}
      {error ? <div className="surface-inline-error" role="alert">{error}</div> : null}
      {!pendingProject ? <LauncherSecondarySurfaces workspace={workspace} locationName={location?.name} workspacePath={effectiveWorkspacePath ?? undefined} tabGroupId={tabGroupId} launcherRef={launcherRef} launcherId={launcherId}
        materializeLauncher={creationTarget || focusProject ? materializeLauncher : undefined}
        sections={sections} onSectionChange={setSection} warmPreview={warmPreview}
        terminalThemeId={terminalThemeId} terminalFontSize={terminalFontSize} visible={visible} busy={busyKind}
        projectTools={projectTools}
        onRun={run} /> : null}
      {sections.agents === 'hidden' ? <div className="launcher-restores"><button type="button" className="launcher-restore" aria-label="Restore Agents" onClick={() => setSection('agents', 'expanded')}><AgentAvatar executorId={executorId} label={selectedExecutor?.label ?? executorId} providerId={selectedProviderId} size={15} />Agents · {selectedExecutor?.label ?? executorId}<ThemeNavigationDownIcon size={12} /></button></div> : null}
    </>} />
  )
}

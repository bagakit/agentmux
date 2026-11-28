import { WorkbenchSlot, WorkbenchSlotScope } from './WorkbenchSlot'
import type { AppWindowDescriptor } from '@agentmux/core/control'
import { Button } from '@agentmux/client-ui/components/Button'
import { workbenchReturnContext } from '../lib/workbench-return-context'
import type { SpaceCloseReceipt } from '@agentmux/core'
import { samePreparedCloseReview } from '../lib/workbench-close-owner'
import { WorkbenchRegionOwner } from './WorkbenchRegionOwners'
import { useWorkbenchTabsClose } from '../hooks/useWorkbenchTabsClose'
import { useSourceWorkbenchClose } from '../hooks/useSourceWorkbenchClose'
import { requiresSourceWorkbenchClose } from '../lib/source-workbench-close'
import { AgentWorkModeBadge } from './AgentWorkModeBadge'
import { agentWorkPlacement, workReferenceHostId } from '../lib/agent-work-mode'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import { useWorkbenchWindowRevision, workbenchWindowPlacement, useWorkbenchDocumentVisibility } from '../lib/workbench-window-registry'
import { openWorkbenchWindow } from '../lib/workbench-windows'
import { useWorkbenchDocument, useWorkbenchWindowDocument, useWorkbenchWindowChrome, useWorkbenchWindowTitle } from '../lib/workbench-document'
import { useAgentConnectorMenu } from '../lib/use-agent-connector-menu'
import { TextInput } from '@agentmux/client-ui/input'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { motePinnedTab, moteTabOrder, useMoteDefaultConversation } from '../lib/mote-quick-preferences'
import { layoutForLogicalRegionFocus, logicalRegionId } from '../lib/region-focus'
import { tabSwitchObservation } from '../lib/tab-switch-observation'
import { trustedRendererEventTimestamp } from '../lib/renderer-event-clock'
import { workbenchProjectionTabReference } from '../lib/workbench-projection'
import { projectedNameRevision } from '../lib/name-authority'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import { SurfaceState } from './SurfaceState'
import type { RenderableServiceNotice } from '../lib/service-window-notice'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent
} from '@dnd-kit/core'
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { createPortal } from 'react-dom'
import { createContext, lazy, memo, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { effectiveSessionViewMode, sessionPresentationById } from '../lib/session-presentation'
import { useWorkbenchActivityPresentation, useWorkbenchRegionLabels, useWorkbenchTabRecord, useWorkbenchTabNameMetadata, useWorkbenchTabSessions } from '../lib/workbench-session-subscriptions'
import { Panel, PanelGroup, type ImperativePanelGroupHandle } from 'react-resizable-panels'
import { WorkbenchSplitHandle } from './WorkbenchSplitHandle'
import { BrowserRegionContent } from './BrowserRegionContent'
import { ConfirmationDialog } from './ConfirmationDialog'
import { FullPageLoadingSurface } from './FullPageLoadingSurface'
import { NewTabSurface } from './NewTabSurface'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { PaneSplitMenu } from './PaneSplitMenu'
import { RegionContextMenu } from './RegionContextMenu'
import {
  REGION_CLASS,
  paneGroupFocusClass,
  regionFocusExpression,
  type RegionFocusExpression
} from '../lib/region-focus'
import { layoutForActiveTopic } from '../lib/scratch-topic-layout'
import { useWorkbenchObjectLayout } from '../hooks/useWorkbenchObjectLayout'
import { mainRegionReference, workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { requestDesktopFocusWorkfaceReveal } from '../lib/desktop-presentation'
import { projectWorkbenchProjection, workbenchZoneUnplacedGroupId, selectWorkbenchProjectionTab, sameWorkbenchProjectionSelection, workbenchProjectionMatches, workbenchProjectionSlotId, workbenchRegionProjectionSlotId, workbenchProjectionTabIds, workbenchProjectionZone, WorkbenchProjectionContext, type WorkbenchProjection } from '../lib/workbench-projection'
import { StableWorkbenchView } from './StableWorkbenchView'
import { workbenchDisplayTabs, workbenchDisplayReferenceMatches, workbenchDisplayOccurrenceAmbiguous, workbenchDisplayGroupMatches, workbenchProjectionSplitPath } from '../lib/workbench-resource-display'
import { workbenchNavigationTabs } from '../lib/workbench-navigation-catalog'
import { useWorkbenchRetainedRegionId, useWorkbenchBrowserPresentation, focusedPrimaryWorkbenchTarget, focusedSecondaryWorkbenchTarget, committedPrimaryWorkbenchTarget, committedSecondaryWorkbenchTarget, workbenchHomePresentationReferences, workbenchBrowserWindowTarget, WorkbenchBrowserTargetsContext, workbenchBrowserStageHostId, workbenchSessionStageHostId, type BrowserControlConfirmation, type WorkbenchViewTarget, type WorkbenchViewTargets } from '../lib/workbench-presentation'
import { opensContextMenuFromKeyboard } from '../lib/context-menu-key'
import { SessionPane } from './SessionPane'
import { OrdinarySpaceMemberViewport } from './OrdinarySpaceMemberViewport'
import { SpaceSourceReaders, useSpaceSourceReader } from './SpaceSourceReaders'
import { originalSourceEntryForSelection, originalSourceEntryByKey, isOriginalSourceWorkspaceProjection } from '../lib/original-space-navigation'
import { spaceMountKey } from '../../../shared/space-mount'
import { mountedRegionKey, mountedSpaceRegions } from '../lib/space-mount-view'
import { MountedExecutionRelation } from './MountedExecutionRelation'
import { SessionRegionHost } from './SessionRegionHost'
import { WorkbenchTabContextMenu } from './WorkbenchTabContextMenu'
import { tabRenameTargets, useWorkbenchTabRename, WorkbenchTabRenameFeedback } from './WorkbenchTabNaming'
import { WorkbenchTabMarks } from './WorkbenchTabMarks'
import { WorkbenchTabStrip } from './WorkbenchTabStrip'
import { WorkbenchEmptyState } from './WorkbenchEmptyState'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { topicSpaceIconTarget } from '../lib/space-object-appearance'
import { MoteWorkfaceContext } from '../lib/mote-workface'
import { resolvePaneColumnEdgeZone } from '../lib/tab-drop-zone'
import { SplitRatioCommitter, synchronizeSplitLayout } from '../lib/split-ratio-commit'
import { moveSessionViewMenu, regionSwapMenuEntries, tabIdsForCloseScope, workbenchSplitMenuEntries } from '../lib/workbench-tab-actions'
import { revealInFileManagerLabel } from '../lib/host-platform'
import { TopRowLeadingChrome } from './TopRowChrome'
import {
  groupIds,
  regionIds,
  clampSplitRatio,
  MIN_SPLIT_PERCENT,
  type SplitDirection,
  type TabGroup,
  type TabGroupLayoutNode,
  type WorkspaceLayout,
  type WorkbenchRegionLayoutNode
} from '@agentmux/layout'
import type { SessionSnapshot } from '../../../shared/contracts'
import { workbenchTabDisplayName, workbenchTabDisplayTitle } from '../lib/workbench-tab-presentation'
import { useNoteFileName } from '../lib/note-source-name'
import { FileNameText } from './FileNameText'
import {
  activeWorkbenchSurface,
  documentKey,
  sourceRegionProjectionReference,
  titleWorkbenchSurface,
  workbenchSurfaces,
  type WorkbenchSurface,
  type WorkbenchTab,
  fileDocumentKey
} from '../lib/workbench-tabs'
import { assertUnreachableSurface, isSessionSurface } from '../lib/workbench-surface-kinds'
import {
  preparedCloseConfirmation,
  lastViewCloseCopy,
  lastViewCloseStops,
  type LastViewCloseConfirmation
} from '../lib/last-view-close-confirmation'
import { tabMarkAgentFactsFor, tabRegionSummary, workbenchTabMarks } from '../lib/workbench-tab-marks'
import { canStopSessionRun, sessionTabTooltip, surfaceTabTooltip } from '../lib/session-metadata'
import { addressableAgentSessionId, copyableAgentSessionIdForTab } from '../lib/tab-control-handoff'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { fileViewAbsolutePath, fileViewActionLocation, fileViewHost, fileViewReadSource, revealFileInFileManager } from '../lib/file-view-path'
import { unplacedWorkbenchCloseTarget, useAppStore } from '../store'
import type { SessionStopOutcome } from '../lib/session-stop-intent'
import { useSessionStopElapsed } from '../lib/use-session-stop-elapsed'
import { useSessionStop } from './SessionStop'
import {
  useBrowserSurfaceReleased,
  useMonacoSurfaceReleased
} from '../lib/surface-memory-budget-coordinator'
import { DESKTOP_SESSION_ATTRIBUTE } from '../../../shared/desktop-actions'

const ThemeStatusDirtyIcon = semanticIconComponent('status.dirty')
const ThemeActionDragIcon = semanticIconComponent('action.drag')
const ThemeActionPinIcon = semanticIconComponent('action.pin')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeActionCreateTabIcon = semanticIconComponent('action.create-tab')
const ThemeActionStopIcon = semanticIconComponent('action.stop')
const ThemeActionCreateDiscussionIcon = semanticIconComponent('action.create-discussion')

/** The actual Work input selects this occurrence; native focus observation does not reveal it. */
function revealSelectedFocusWorkface(reference: { displayWorkspaceId: string; groupId: string; tabId: string; regionId: string }): void {
  const choice = useAppStore.getState().workbenchSpaceSelection
  if (choice && sameWorkbenchProjectionSelection(mainRegionReference(choice), reference)) requestDesktopFocusWorkfaceReveal(choice)
}


const GitWorkbenchPane = lazy(async () => {
  const module = await import('../features/git/GitWorkbenchPane')
  return { default: module.GitWorkbenchPane }
})

const GitBranchDiffPane = lazy(async () => {
  const module = await import('../features/git/diff/GitBranchDiffPane')
  return { default: module.GitBranchDiffPane }
})

const FileSurfaceView = lazy(async () => {
  const module = await import('./FileSurfaceView')
  return { default: module.FileSurfaceView }
})

type DragTabData = { kind: 'tab'; tabId: string; groupId: string }
type DropData = DragTabData | { kind: 'pane'; groupId: string }
type SplitTarget = { groupId: string; direction: SplitDirection }
const EMPTY_VIEW_TARGETS: readonly WorkbenchViewTarget[] = []
type WorkbenchWindowTarget = Pick<AppWindowDescriptor, 'windowId' | 'target'>
const EMPTY_WINDOW_TARGETS: readonly WorkbenchWindowTarget[] = []
// Presentation requests keep exact original hosts alive; they never invent a DOM destination.
const WorkbenchWindowTargetsContext = createContext(EMPTY_WINDOW_TARGETS)

function useTabNoteName(tab: WorkbenchTab) {
  const surface = titleWorkbenchSurface(tab)
  return useNoteFileName(surface.kind === 'file' ? surface.workspaceId : undefined, surface.kind === 'file' ? surface.path : undefined)
}

function DragPreview({ tab }: { tab: WorkbenchTab }) {
  const noteName = useTabNoteName(tab)
  const sessions = useWorkbenchTabSessions(tab)
  const sessionNameMetadata = useWorkbenchTabNameMetadata(tab)
  const agentNames = useWorkbenchTabRecord('agentNames', tab)
  const timelines = useWorkbenchTabRecord('timelines', tab)
  const label = workbenchTabDisplayName(tab, sessions, agentNames, timelines, sessionNameMetadata, noteName)
  return (
    <div className="tab-drag-preview">
      <ThemeActionDragIcon size={12} />
      <span>{label}</span>
    </div>
  )
}

function SortableWorkbenchTab({
  tab,
  group,
  workspaceId,
  visible
}: {
  tab: WorkbenchTab
  group: TabGroup
  workspaceId: string
  visible: boolean
}) {
  const projection = useContext(WorkbenchProjectionContext)
  const mote = useContext(MoteWorkfaceContext)
  const sessions = useWorkbenchTabSessions(tab)
  const sessionNameMetadata = useWorkbenchTabNameMetadata(tab)
  const agentNames = useWorkbenchTabRecord('agentNames', tab)
  const timelines = useWorkbenchTabRecord('timelines', tab)
  const dirtyDocuments = useAppStore((state) => state.dirtyDocuments)
  const activateTab = useAppStore.getState().activateTab
  const renameTab = useAppStore.getState().renameTab
  const renameAgent = useAppStore.getState().renameAgent
  const moveTabToNewGroup = useAppStore.getState().moveTabToNewGroup
  const arrangeTabRegions = useAppStore.getState().arrangeTabRegions
  const config = useAppStore((state) => state.config)
  const localHome = useAppStore((state) => state.localHome)
  const moveSessionViewToWorkspace = useAppStore.getState().moveSessionViewToWorkspace
  const reportError = useAppStore.getState().reportError
  const surface = titleWorkbenchSurface(tab)
  const session = isSessionSurface(surface)
    ? sessions.find((item) => item.id === surface.sessionId)
    : null
  // 标签上画的标记序列：一张 Tab 可以含多个 Region，标签要画出它的种类构成，而不是只画标题那一个。
  // 「谁是 Agent」的判断在 `tabMarkAgentFactsFor` 里，不在这里——这个文件在 node 里 import 不了（经
  // api.ts 的一个 vite define），留在这里的任何取值判断都无法被测试执行到。这里只剩一句转发。
  const agentFactsFor = tabMarkAgentFactsFor(sessions, config?.executors, config?.appearance.agentAvatars, config ? workReferenceHostId(config.hosts) : null)
  const primaryWorkMode = session?.kind === 'agent' ? agentWorkPlacement(session, config ? workReferenceHostId(config.hosts) : null).mode : null
  const marks = workbenchTabMarks(tab, agentFactsFor)
  // 标记簇在上限处截断且刻意不画 `+N`（标签宽度极紧）。折掉的种类改由 tooltip 兜住，两条 tooltip
  // 路径都取它——没有 Session 的多 Region Tab 同样需要（见 `surfaceTabTooltip`）。
  const regionSummary = tabRegionSummary(tab, agentFactsFor)
  // The one place a tab's shown name is decided: the naming SSOT chain, fed the Store's own facts. It is
  // NOT `session.label` — that is only the chain's lowest tier (Provider·Workspace), overridden by a user
  // rename, a single Agent's own name, or the multi-Agent family name.
  const noteName = useTabNoteName(tab)
  const { name: displayName, agent: titleAgent } = workbenchTabDisplayTitle(tab, sessions, agentNames, timelines, sessionNameMetadata, noteName)
  const copyableAgentSessionId = copyableAgentSessionIdForTab(tab)
  const source = useAppStore(state => surface.kind === 'file' ? fileViewReadSource(state, tab.id, surface) : undefined)
  const location = surface.kind === 'file' ? fileViewActionLocation(surface, source) : undefined
  const fileHost = location && surface.kind === 'file' ? fileViewHost(location, config?.workspaces.find(item => item.id === surface.workspaceId)?.hostId) : undefined
  const fileActions = location && (location.kind === 'source' || fileHost === 'local') ? {
    path: location.kind === 'source' ? location.source.query.path : location.path,
    absolutePath: () => fileViewAbsolutePath(useAppStore.getState(), location),
    revealLabel: revealInFileManagerLabel(),
    ...(fileHost === 'local' ? { onReveal: () => revealFileInFileManager(location, reportError) } : {}),
    home: fileHost === 'local' ? localHome : '',
    copyPathsAsAbsolute: config?.copyPathsAsAbsolute
  } : undefined
  // Only a Session projection can be moved, and only the Region actually carrying it. A file or
  // launcher View has no Session identity to relocate, so it offers no destinations at all. The
  // destinations and the click action come from ONE decision in the lib — see moveSessionViewMenu
  // for the two mutations that survived when the component judged this twice on its own.
  const moveSessionView = moveSessionViewMenu({
    surface,
    workspaces: config?.workspaces ?? [],
    currentWorkspaceId: tab.workspaceId,
    move: moveSessionViewToWorkspace
  })
  const placed = useAppStore(state => workbenchDisplayReferenceMatches(state.layouts[workspaceId], { groupId: group.id, tabId: tab.id }))
  const unplacedGroup = projection?.entity.kind === 'zone' && group.id === workbenchZoneUnplacedGroupId(projection.entity.zoneId)
  const dirty =
    surface.kind === 'file'
      ? Boolean(dirtyDocuments[fileDocumentKey(surface)])
      : false
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
    disabled: projection?.placementConfirmed === false || Boolean(projection && !placed),
    data: { kind: 'tab', tabId: tab.id, groupId: group.id } satisfies DragTabData
  })
  const switchTarget = useMemo(() => ({ presentationId: projection?.presentationId ?? (mote?.floating ? 'mote' : 'space'),
    ...(projection ? workbenchProjectionTabReference(projection, group.id, tab)
      : { displayWorkspaceId: workspaceId, groupId: group.id, tabId: tab.id, regionId: tab.layout.activeRegionId }) }),
  [projection, Boolean(mote?.floating), workspaceId, group.id, tab.id, tab.layout.activeRegionId])
  useLayoutEffect(() => {
    if (visible && group.activeTabId === tab.id) tabSwitchObservation.selected(switchTarget, 'layout-effect')
  }, [visible, group.activeTabId, tab.id, switchTarget])
  const tabClose = useWorkbenchTabsClose()
  const { closing } = tabClose
  const [displayTargets, setDisplayTargets] = useState<{
    displayWorkspaceId: string; groupId: string; label: string; linked: boolean
  }[]>([])
  const [bindingPending, setBindingPending] = useState(false)
  const [bindingMenuOpen, setBindingMenuOpen] = useState(false)
  // Inspect display metadata only when this menu opens; terminal output and unrelated tab renders
  // do not enumerate all layouts. A binding result refreshes the same controlled facts.
  function refreshDisplayTargets(): void {
    const state = useAppStore.getState()
    setDisplayTargets(Object.entries(state.layouts).flatMap(([displayWorkspaceId, layout]) => {
      const name = state.config?.workspaces.find(workspace => workspace.id === displayWorkspaceId)?.name ?? displayWorkspaceId
      return groupIds(layout.root).flatMap((groupId, index) => {
        const target = layout.groups.find(group => group.id === groupId)
        return target ? [{ displayWorkspaceId, groupId, label: `${name} · Group ${index + 1}`, linked: target.tabOrder.includes(tab.id) }] : []
      })
    }))
  }
  useEffect(() => {
    if (!bindingMenuOpen) return
    refreshDisplayTargets()
    return useAppStore.subscribe((state, previous) => {
      if (state.layouts !== previous.layouts || state.config !== previous.config) refreshDisplayTargets()
    })
    // This subscription exists only for the open menu and reads no Session/output facts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bindingMenuOpen, tab.id])
  async function changeDisplayBinding(displayWorkspaceId: string, groupId: string, linked: boolean): Promise<void> {
    if (bindingPending) return
    setBindingPending(true)
    try {
      await useAppStore.getState().setTabDisplayPlacement(tab.id, displayWorkspaceId, groupId, linked)
    } catch (error) {
      reportError(error)
    } finally {
      refreshDisplayTargets()
      setBindingPending(false)
    }
  }
  // Inline rename reuses the topic-row pattern: a right-click menu entry flips the tab into an input, no
  // second menu infrastructure. `rename` says which name this edit targets so one input serves both.
  const naming = useWorkbenchTabRename({ displayName, targets: tabRenameTargets(tab, sessions, agentNames, timelines),
    revision: target => projectedNameRevision(useAppStore.getState().nameLabels, target.kind, target.id),
    save: (target, value, revision) => {
      if (tab.source) {
        reportError(new Error('The original Source rename action is unavailable here. Use the original Core controls; the local workface was not changed.'))
        return Promise.resolve(false)
      }
      return target.kind === 'tab' ? renameTab(target.id, value, revision) : renameAgent(target.id, value, revision)
    } })
  const { rename } = naming
  const renameInput = useRef<HTMLInputElement>(null)
  const fullTabTooltip = session ? sessionTabTooltip(session, displayName, regionSummary) : surfaceTabTooltip(displayName, regionSummary)
  const nameTooltip = useWorkbenchNameTooltip(displayName, fullTabTooltip.split('\n').slice(1).join('\n'), !visible || bindingMenuOpen || rename !== null || isDragging)
  // Let the closing menu release its focus trap before focusing this editor.
  useEffect(() => {
    if (bindingMenuOpen) return
    renameInput.current?.focus(); renameInput.current?.select()
  }, [rename === null, bindingMenuOpen])

  async function requestTabsClose(tabIds: readonly string[]): Promise<void> {
    if (unplacedGroup) {
      await tabClose.requestUnplacedTab(tab.id, displayName)
      return
    }
    await tabClose.request({ workspaceId, group, tabIds, subject: displayName })
  }

  async function requestClose(event: React.MouseEvent): Promise<void> {
    event.stopPropagation()
    await requestTabsClose([tab.id])
  }


  const tabIndex = group.tabOrder.indexOf(tab.id)

  return (
    <>
      <WorkbenchTabContextMenu
        canCloseOthers={!unplacedGroup && tabIndex >= 0 && group.tabOrder.length > 1}
        canCloseLeft={!unplacedGroup && tabIndex > 0}
        canCloseRight={!unplacedGroup && tabIndex >= 0 && tabIndex < group.tabOrder.length - 1}
        canMoveToNewGroup={(!projection || placed) && group.tabOrder.length > 1}
        tabId={tab.id}
        onOpenWindow={() => void openWorkbenchWindow({ kind: 'tab', displayWorkspaceId: workspaceId, groupId: group.id, tabId: tab.id })}
        copyableAgentSessionId={copyableAgentSessionId}
        {...(fileActions ? { fileActions } : {})}
        writeClipboardText={async (text) => {
          await copyTextToClipboard(text, reportError)
        }}
        onRenameTab={naming.begin}
        renameLabel={naming.label}
        onClose={() => void requestTabsClose([tab.id])}
        onCloseOthers={() => void requestTabsClose(tabIdsForCloseScope(group.tabOrder, tab.id, 'others'))}
        onCloseLeft={() => void requestTabsClose(tabIdsForCloseScope(group.tabOrder, tab.id, 'left'))}
        onCloseRight={() => void requestTabsClose(tabIdsForCloseScope(group.tabOrder, tab.id, 'right'))}
        onMoveToNewGroup={(direction) => moveTabToNewGroup(
          workspaceId,
          tab.id,
          group.id,
          group.id,
          direction
        )}
        // 重排的是**这张**被右键点中的 Tab，不是当前活动的那张——非活动 Tab 上右键时，
        // 用活动 Tab 的格数会按错的容量过滤预设（列出摆不成的档，或藏掉摆得成的档）。
        regionCount={Object.keys(tab.regions).length}
        onArrange={(mode) => arrangeTabRegions(tab.workspaceId, tab.id, mode)}
        moveSessionViewTargets={moveSessionView.targets}
        onMoveSessionView={moveSessionView.onSelect}
        displayTargets={displayTargets}
        bindingPending={bindingPending}
        onOpenChange={(open) => { if (open) refreshDisplayTargets(); setBindingMenuOpen(open) }}
        onDisplayBindingChange={(displayWorkspaceId, groupId, linked) => void changeDisplayBinding(displayWorkspaceId, groupId, linked)}
      >
        <button
          ref={setNodeRef}
          type="button"
          data-workbench-tab-id={tab.id}
          className={`workbench-tab ${primaryWorkMode && primaryWorkMode !== 'local' ? 'workbench-tab--remote' : ''} ${group.activeTabId === tab.id ? 'workbench-tab--active' : ''} ${
            isDragging ? 'workbench-tab--dragging' : ''
          }`}
          {...(session ? { [DESKTOP_SESSION_ATTRIBUTE]: session.id } : {})}
          style={{ transform: CSS.Translate.toString(transform), transition }}
          {...nameTooltip.props}
          aria-current={mote && group.activeTabId === tab.id ? 'page' : undefined}
          onClick={event => {
            const handlerStartMonoMs = performance.now()
            const selectedSurface = tab.regions[switchTarget.regionId]
            const mode = selectedSurface?.kind === 'agent' ? effectiveSessionViewMode(useAppStore.getState(), selectedSurface.sessionId)
              : selectedSurface?.kind === 'terminal' ? 'terminal' : selectedSurface ? 'other' : 'unknown'
            const observationId = tabSwitchObservation.begin(switchTarget, mode, trustedRendererEventTimestamp(event.nativeEvent, window), handlerStartMonoMs)
            let actionResult: 'returned' | 'threw' = 'threw'
            try {
              if (projection) selectWorkbenchProjectionTab(projection, group.id, tab)
              else if (mote) mote.selectTab(tab.id, group.id)
              else activateTab(workspaceId, group.id, tab.id, 'local')
              if (!mote && (useAppStore.getState().mainSurface === 'workbench' || useAppStore.getState().mainSurface === 'agents')) revealSelectedFocusWorkface(switchTarget)
              actionResult = 'returned'
            } finally { tabSwitchObservation.actionEnded(observationId, actionResult) }
            if (visible && group.activeTabId === tab.id) tabSwitchObservation.selected(switchTarget, 'already-selected-handler')
          }}
          {...attributes}
          {...listeners}
          aria-describedby={[attributes['aria-describedby'], nameTooltip.props['aria-describedby']].filter(Boolean).join(' ') || undefined}
        >
          <WorkbenchTabMarks marks={marks} />
          {rename ? (
            <TextInput
              ref={renameInput}
              className="workbench-tab__rename"
              aria-label={rename.label}
              value={rename.value}
              onChange={event => naming.change(event.target.value)}
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              onBlur={() => void naming.commit('blur')}
              onKeyDown={(event) => {
                event.stopPropagation()
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void naming.commit()
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  naming.cancel()
                }
              }}
            />
          ) : (
            <span className="workbench-tab__label" data-agent-title-source={titleAgent && (titleAgent.nameSource ?? '')}>
              {surface.kind === 'file' && displayName === surface.path.split('/').at(-1)
                ? <FileNameText name={displayName} /> : displayName}
            </span>
          )}
          {session?.kind === 'agent' ? <AgentWorkModeBadge source={session} hosts={config?.hosts} embedded /> : null}
          {dirty ? <ThemeStatusDirtyIcon size={6} className="workbench-tab__dirty" role="img" aria-hidden="false" aria-label="Unsaved" /> : null}
          <span
            role="button"
            tabIndex={0}
            className="workbench-tab__close"
            aria-label={`Close ${displayName}`}
            title={motePinnedTab(mote?.defaultConversation, workspaceId, group.id, tab.id) ? 'Main Agent · unset in Profile to close' : `Close ${displayName}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => void requestClose(event)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') void requestClose(event as never)
            }}
          >
            {motePinnedTab(mote?.defaultConversation, workspaceId, group.id, tab.id) ? <ThemeActionPinIcon size={11} aria-label="Main Agent" /> : <ThemeActionCloseIcon size={11} />}
          </span>
        </button>
      </WorkbenchTabContextMenu>
      {nameTooltip.content}
      <WorkbenchTabRenameFeedback anchor={renameInput} notice={visible ? rename?.incomplete ?? null : null}>
        <ServiceWindowNotice notice={rename?.incomplete ?? null} />
      </WorkbenchTabRenameFeedback>
      {tabClose.dialog}
    </>
  )
}

type SurfaceContentProps = {
  surface: WorkbenchSurface
  tabId: string
  groupId: string | undefined
  surfaceVisible: boolean
  nativeSurfacesVisible: boolean
  interactiveResize: boolean
  headerPortalTargetId: string | null
  /** 这一格的焦点表达。只有 browser 那格真用得到（原生视图要让位），但由上游一次算好传下来。 */
  focus: RegionFocusExpression
  focusForPresentation: (target: WorkbenchViewTarget) => RegionFocusExpression
  primaryPresentationHostId?: string | undefined
  browserFrame?: ((content: ReactNode, target: WorkbenchViewTarget) => ReactNode) | undefined
  onBrowserInputSelected?: ((target: WorkbenchViewTarget) => void) | undefined
  onBrowserRegionSplit?: ((direction: SplitDirection) => void) | undefined
  onBrowserRegionClose?: ((target?: WorkbenchViewTarget) => void) | undefined
}

function WorkbenchLauncher({ tabId, regionId, tabGroupId, visible }: {
  tabId: string; regionId: string; tabGroupId: string; visible: boolean
}) {
  const presented = useRef(false)
  useLayoutEffect(() => {
    if (visible) presented.current = true
  }, [visible])
  // Restored placement and saved inputs belong to the existing owners. The editor starts on first display.
  if (!visible && !presented.current) return null
  return <NewTabSurface tabId={tabId} regionId={regionId} tabGroupId={tabGroupId} visible={visible} />
}

function SurfaceContent({ surface, ...props }: SurfaceContentProps) {
  const monacoReleased = useMonacoSurfaceReleased(surface.regionId)
  const browserReleased = useBrowserSurfaceReleased(surface.regionId)
  const browserPresentation = useWorkbenchBrowserPresentation()
  const browserTargets = useContext(WorkbenchBrowserTargetsContext)
  const independentDocument = useWorkbenchDocument() !== document
  const windowDocument = useWorkbenchWindowDocument()
  const windows = useContext(WorkbenchWindowTargetsContext)
  const documentWindow = independentDocument ? windows.find(window => window.windowId === windowDocument?.windowId)?.target : undefined
  const nativeWindowTarget = independentDocument ? documentWindow : windows.find(({ target }) => target && target.kind !== 'surface' &&
    target.tabId === props.tabId && (target.kind === 'tab' || target.regionId === surface.regionId))?.target
  return <SurfaceContentBody {...props} surface={surface} monacoReleased={monacoReleased}
    browserReleased={browserReleased} browserPresentation={browserPresentation} browserTargets={browserTargets}
    independentDocument={independentDocument} nativeWindowTarget={nativeWindowTarget} />
}

// Shared resource notifications can change another Region's facts. Keep their lightweight
// readers outside the content body so unchanged facts preserve the original child tree.
const SurfaceContentBody = memo(function SurfaceContentBody({
  surface,
  tabId,
  groupId,
  surfaceVisible,
  nativeSurfacesVisible,
  interactiveResize,
  headerPortalTargetId,
  focus,
  focusForPresentation,
  browserFrame,
  onBrowserInputSelected,
  onBrowserRegionSplit,
  onBrowserRegionClose,
  primaryPresentationHostId,
  monacoReleased,
  browserReleased,
  browserPresentation,
  browserTargets,
  independentDocument,
  nativeWindowTarget
}: SurfaceContentProps & {
  monacoReleased: boolean
  browserReleased: boolean
  browserPresentation: ReturnType<typeof useWorkbenchBrowserPresentation>
  browserTargets: readonly WorkbenchViewTarget[]
  independentDocument: boolean
  nativeWindowTarget: AppWindowDescriptor['target'] | undefined
}) {
  if (surface.kind === 'launcher' && surface.sourceUnavailable) return <SurfaceState title={`Original ${surface.sourceUnavailable.kind} Region unavailable`}
    description={surface.sourceUnavailable.issue} />
  if (isSessionSurface(surface)) {
    const original = (
      <SessionPane
        sessionId={surface.sessionId}
        surfaceKind={surface.kind}
        interactiveResize={interactiveResize}
        visible={surfaceVisible}
        headerPortalTargetId={headerPortalTargetId}
        presentations={surface.kind === 'agent' ? browserTargets.filter(target => target.reference?.tabId === tabId &&
          target.hostId !== primaryPresentationHostId && (!target.projection || target.projection.entity.kind !== 'region' || target.projection.entity.regionId === surface.regionId)) : []}
        renderPresentationFrame={browserFrame}
        onPresentationSelected={onBrowserInputSelected}
        linkOrigin={{
          workspaceId: surface.workspaceId,
          ...(groupId ? { tabGroupId: groupId } : {}),
          tabId,
          regionId: surface.regionId,
          sessionId: surface.sessionId
        }}
      />
    )
    return surface.kind === 'agent' ? <OrdinarySpaceMemberViewport tabId={tabId} regionId={surface.regionId} sessionId={surface.sessionId}
      visible={surfaceVisible} active={surfaceVisible} interactiveResize={interactiveResize}>{original}</OrdinarySpaceMemberViewport> : original
  }
  if (surface.kind === 'git') {
    return <Suspense fallback={<FullPageLoadingSurface scope="region" phase="loading" eyebrow="Git" title="Opening Git" detail="Restoring the saved Git reading target." />}>
      <GitWorkbenchPane surface={surface} released={monacoReleased} visible={surfaceVisible} />
    </Suspense>
  }
  if (surface.kind === 'git-diff') {
    return (
      <Suspense fallback={<FullPageLoadingSurface scope="region" phase="loading" eyebrow="Git diff" title="Loading diff" detail="Bringing up the fixed commit comparison." />}>
        <GitBranchDiffPane surface={surface} released={monacoReleased} visible={surfaceVisible} />
      </Suspense>
    )
  }
  if (surface.kind === 'file') {
    return (
      <Suspense fallback={<FullPageLoadingSurface scope="region" phase="loading" eyebrow="File" title="Loading file" detail="Loading file content" />}>
        <FileSurfaceView tabId={tabId} surface={surface} released={monacoReleased} visible={surfaceVisible} />
      </Suspense>
    )
  }
  if (surface.kind === 'browser') {
    const windowTarget = independentDocument ? workbenchBrowserWindowTarget(browserTargets, browserPresentation, surface.regionId) : undefined
    const presentedTargets = windowTarget ? browserTargets.map(target => target === windowTarget
      ? { ...target, active: browserPresentation.active, visible: nativeSurfacesVisible } : target) : browserTargets
    const windowReference = nativeWindowTarget && nativeWindowTarget.kind !== 'surface' ? { displayWorkspaceId: nativeWindowTarget.displayWorkspaceId,
      groupId: nativeWindowTarget.groupId, tabId: nativeWindowTarget.tabId, regionId: surface.regionId } : undefined
    const mainReference = browserPresentation.reference ? { ...browserPresentation.reference, regionId: surface.regionId } : undefined
    const reference = independentDocument && nativeWindowTarget?.kind !== 'surface' ? windowReference : mainReference ?? windowReference
    // The physical primary stage stays in this original tree. A native window
    // supplies its exact occurrence without creating another placement target.
    const primaryTarget: WorkbenchViewTarget | undefined = reference && browserPresentation.tabHostId ? {
      hostId: browserPresentation.tabHostId, reference, surface: browserPresentation.surface ?? 'space',
      active: browserPresentation.active, visible: nativeSurfacesVisible,
      ...(browserPresentation.controlsOpen === undefined ? {} : { controlsOpen: browserPresentation.controlsOpen })
    } : undefined
    const primaryStage = primaryTarget && reference ? {
      occurrence: { presentationId: `browser-primary:${JSON.stringify([tabId, surface.regionId])}`, location: reference,
        returnContext: workbenchReturnContext(browserPresentation, reference) ?? undefined },
      stageHostId: primaryTarget.hostId, visible: nativeSurfacesVisible, active: browserPresentation.active,
      yieldToFocusRing: focus.nativeViewYieldsToRing, target: primaryTarget
    } : undefined
    return (
      <BrowserRegionContent key={surface.browserId}
        tab={surface}
        onRegionSplit={onBrowserRegionSplit}
        regionSplitSurface={browserPresentation.surface ?? (browserPresentation.survey ? 'survey' : undefined)}
        onRegionClose={onBrowserRegionClose}
        presentations={presentedTargets.flatMap(target => target.reference?.tabId === tabId && (!target.projection || target.projection.entity.kind !== 'region' || target.projection.entity.regionId === surface.regionId)
          ? [{ occurrence: { presentationId: workbenchBrowserStageHostId(target, surface.regionId), location: { ...target.reference, regionId: surface.regionId },
              ...(target.surface === 'mote' ? { layoutHost: 'sole' as const } : {}),
              returnContext: workbenchReturnContext(independentDocument && Object.hasOwn(browserPresentation, 'returnContext')
                ? { ...target, returnContext: browserPresentation.returnContext } : target, { ...target.reference, regionId: surface.regionId }) ?? undefined },
            stageHostId: workbenchBrowserStageHostId(target, surface.regionId), visible: target.visible !== false,
            active: target.active, yieldToFocusRing: focusForPresentation(target).nativeViewYieldsToRing, target }] : [])}
        primaryStage={primaryStage}
        renderPresentationFrame={browserFrame}
        onPresentationInputSelected={onBrowserInputSelected}
        visible={nativeSurfacesVisible}
        released={browserReleased}
        presentationTargetId={windowTarget?.hostId ?? primaryPresentationHostId ?? browserPresentation.tabHostId}
        controlPanelOpen={browserPresentation.survey ? browserPresentation.controlsOpen : undefined}
        onControlConfirmation={browserPresentation.onBrowserControlConfirmation}
      />
    )
  }
  // Launcher, named rather than reached by falling through. A bare `return <NewTabSurface/>` tail would
  // render a sixth kind as an empty start page — the pane looks fine and does the wrong thing, with no
  // compile error. Naming the case lets `assertUnreachableSurface` refuse to type-check that day.
  if (surface.kind === 'launcher') {
    if (!groupId) return <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
      step: 'Original launcher retained', mode: 'Its Group placement is not confirmed. No new Session has been started.',
      restore: 'Choose an existing discussion or the original Group in Space before starting work here.'
    } }} />
    return (
      <WorkbenchLauncher
        tabGroupId={groupId}
        tabId={tabId}
        regionId={surface.regionId}
        visible={surfaceVisible}
      />
    )
  }
  return assertUnreachableSurface(surface)
})

type RegionSwapTargets = Parameters<typeof regionSwapMenuEntries>[0]['regions']

const WorkbenchRegionTree = memo(function WorkbenchRegionTree(props: {
  tab: WorkbenchTab
  groupId: string | undefined
  surfaceVisible: boolean
  nativeSurfacesVisible: boolean
  interactiveResize: boolean
  headerPortalTargetId: string | null
  regionTarget?: WorkbenchViewTarget | undefined
}) {
  const { tab } = props
  const documentVisible = useWorkbenchDocumentVisibility(useWorkbenchDocument())
  const [dragging, setDragging] = useState(false)
  const labels = useWorkbenchRegionLabels(tab)
  const swapTargets = useMemo(() => regionIds(tab.layout.root).flatMap(regionId =>
    tab.regions[regionId] ? [{ regionId, label: labels[regionId]! }] : []), [labels, tab.regions, tab.layout.root])
  // Layout slots may collapse or move; original Region content remains keyed by
  // its durable identity until that Region is actually removed.
  return <>
    <WorkbenchRegionNode tab={tab} node={tab.layout.root} nodePath="" surfaceVisible={props.surfaceVisible && documentVisible} onDragging={setDragging} />
    {regionIds(tab.layout.root).filter(regionId => tab.regions[regionId]).map(regionId =>
      <WorkbenchRegionOwner key={regionId} regionId={regionId}><WorkbenchRegionLeaf {...props} node={{ type: 'leaf', regionId }} swapTargets={swapTargets}
        interactiveResize={props.interactiveResize || dragging} /></WorkbenchRegionOwner>)}
  </>
})

function WorkbenchRegionNode({ node, nodePath, tab, surfaceVisible, onDragging }: {
  node: WorkbenchRegionLayoutNode
  nodePath: string
  tab: WorkbenchTab
  surfaceVisible: boolean
  onDragging: (active: boolean) => void
}) {
  return <WorkbenchSlotScope generation={node.type}>{node.type === 'leaf'
    ? <WorkbenchRegionSlot regionId={node.regionId} />
    : <WorkbenchRegionBranch node={node} nodePath={nodePath} tab={tab} surfaceVisible={surfaceVisible} onDragging={onDragging}>
      <WorkbenchRegionNode node={node.first} nodePath={nodePath ? `${nodePath}.first` : 'first'} tab={tab} surfaceVisible={surfaceVisible} onDragging={onDragging} />
      <WorkbenchRegionNode node={node.second} nodePath={nodePath ? `${nodePath}.second` : 'second'} tab={tab} surfaceVisible={surfaceVisible} onDragging={onDragging} />
    </WorkbenchRegionBranch>}</WorkbenchSlotScope>
}

// 一格（leaf）单独成组件：消费键盘关格意图的 effect、以及「关这一格要不要确认」的决定，都得跑在组件顶层
// hook 里——它们够不着 node.type 分支之后。拆出来后这些 hook 无条件执行，套路同 WorkbenchRegionBranch。
type WorkbenchRegionLeafProps = Parameters<typeof WorkbenchRegionContent>[0] & { regionTarget?: WorkbenchViewTarget | undefined }
function confirmedRegionTarget(regionTarget: WorkbenchViewTarget | undefined, tabId: string, regionId: string): WorkbenchViewTarget | undefined {
  const reference = regionTarget?.reference
  const scope = regionTarget?.projection
  return scope?.entity.kind === 'region' && scope.entity.regionId === regionId &&
    reference?.regionId === regionId && reference.tabId === tabId && reference.displayWorkspaceId === scope.displayWorkspaceId &&
    scope.catalog.locations.some(location => sameWorkbenchProjectionSelection(location, reference))
    ? regionTarget : undefined
}
function WorkbenchRegionSlot({ regionId }: { regionId: string }) {
  const parent = useWorkbenchBrowserPresentation()
  return <WorkbenchSlot id={`${parent.tabHostId}:region:${regionId}`} className="workbench-region-slot" />
}
function WorkbenchRegionLeaf({ regionTarget, ...props }: WorkbenchRegionLeafProps) {
  useWorkbenchWindowRevision()
  const windowTargets = useContext(WorkbenchWindowTargetsContext)
  const windowTarget = windowTargets.find(({ target }) => target?.kind === 'region' &&
    target.tabId === props.tab.id && target.regionId === props.node.regionId)?.target ?? undefined
  const independentDocument = useWorkbenchDocument() !== document
  const parent = useWorkbenchBrowserPresentation()
  const target = confirmedRegionTarget(regionTarget, props.tab.id, props.node.regionId)
  const homeId = `${parent.tabHostId}:region:${props.node.regionId}`
  const detached = workbenchWindowPlacement(windowTarget ?? (parent.reference
    ? { kind: 'region', displayWorkspaceId: parent.reference.displayWorkspaceId, groupId: parent.reference.groupId, tabId: props.tab.id, regionId: props.node.regionId } : null))
  const visible = Boolean(detached) || independentDocument || (target ? target.visible !== false : props.surfaceVisible)
  return <StableWorkbenchView kind="region" nativeRegionId={props.node.regionId} homeId={homeId} targetId={target?.hostId ?? null} active={target?.active ?? parent.active}
      visible={visible}
      retainedRegionId={target?.retainedRegionId ?? parent.retainedRegionId}
      surface={target?.surface ?? parent.surface} moteInputIntent={target?.moteInputIntent ?? parent.moteInputIntent} moteContextKey={target ? target.moteContextKey : parent.moteContextKey}
      survey={target ? target.surface === 'survey' : parent.survey} controlsOpen={target?.controlsOpen ?? parent.controlsOpen}
      onBrowserControlConfirmation={parent.onBrowserControlConfirmation} onSelectRegion={target?.onSelectRegion ?? parent.onSelectRegion}
      projection={target?.projection ?? parent.projection} reference={target?.reference ?? parent.reference} returnSelection={target?.returnSelection ?? parent.returnSelection} windowTarget={windowTarget}
      homeNotice={target && props.surfaceVisible ? <div role="status" className="workbench-restore-notice">This Region is shown in the selected presentation. Close that presentation to return it here.</div> : undefined}>
      <WorkbenchRegionContent {...props} primaryPresentationHostId={target?.hostId ?? parent.tabHostId} surfaceVisible={visible} nativeSurfacesVisible={detached || independentDocument ? visible : target ? visible : props.nativeSurfacesVisible}
        headerPortalTargetId={target?.surface === 'focus' ? null : target?.headerPortalTargetId ?? props.headerPortalTargetId} />
    </StableWorkbenchView>
}

function SpatialRegionWindowTitle({ title }: { title: string | null }) {
  useWorkbenchWindowTitle(title)
  return null
}
function SpatialTabWindowTitle({ tab }: { tab: WorkbenchTab }) {
  const sessions = useWorkbenchTabSessions(tab), note = useTabNoteName(tab)
  const metadata = useWorkbenchTabNameMetadata(tab)
  const names = useWorkbenchTabRecord('agentNames', tab), timelines = useWorkbenchTabRecord('timelines', tab)
  useWorkbenchWindowTitle(workbenchTabDisplayName(tab, sessions, names, timelines, metadata, note))
  return null
}

function WorkbenchRegionContent({
  node,
  tab,
  swapTargets,
  groupId,
  surfaceVisible,
  nativeSurfacesVisible,
  interactiveResize,
  headerPortalTargetId,
  primaryPresentationHostId
}: {
  node: Extract<WorkbenchRegionLayoutNode, { type: 'leaf' }>
  tab: WorkbenchTab
  swapTargets: RegionSwapTargets
  groupId: string | undefined
  surfaceVisible: boolean
  nativeSurfacesVisible: boolean
  interactiveResize: boolean
  headerPortalTargetId: string | null
  primaryPresentationHostId?: string | undefined
}) {
  const documentVisible = useWorkbenchDocumentVisibility(useWorkbenchDocument())
  surfaceVisible = surfaceVisible && documentVisible
  nativeSurfacesVisible = nativeSurfacesVisible && documentVisible
  const browserPresentation = useWorkbenchBrowserPresentation()
  const mote = useContext(MoteWorkfaceContext)
  const actualTopic = useAppStore(state => {
    const resource = state.config?.workspaces.find(item => item.id === tab.workspaceId)
    return tab.topicId ? scratchTopicsForWorkspace(state.scratchTopicSnapshots, resource)?.find(item => item.id === tab.topicId) : undefined
  })
  const actualDefaults = useMoteDefaultConversation(actualTopic, tab.workspaceId, surfaceVisible)
  const focusRegion = useAppStore.getState().focusRegion
  const retainedRegionId = useWorkbenchRetainedRegionId()
  const splitRegion = useAppStore.getState().splitRegion
  const arrangeTabRegions = useAppStore.getState().arrangeTabRegions
  const swapRegions = useAppStore.getState().swapRegions
  const promoteRegionToTab = useAppStore.getState().promoteRegionToTab
  const reportError = useAppStore.getState().reportError
  const [confirmingClose, setConfirmingClose] = useState<{ confirmation: LastViewCloseConfirmation; record: SpaceCloseReceipt; keep: SpaceCloseReceipt | null } | null>(null)
  const [closingRegion, setClosingRegion] = useState(false)
  const sourceClose = useSourceWorkbenchClose()
  const chrome = useWorkbenchWindowChrome()
  const leading = chrome?.target.kind === 'region' ? chrome.target.regionId === node.regionId
    : chrome?.target.kind === 'tab' && chrome.target.tabId === tab.id && swapTargets[0]?.regionId === node.regionId
  const surface = tab.regions[node.regionId]
  const projectionSource = sourceRegionProjectionReference(surface)
  const source = useAppStore(state => projectionSource ? originalSourceEntryByKey(state, spaceMountKey(projectionSource.reference)) : undefined)
  const sourceSnapshot = useAppStore(state => source ? state.mountedSpaceObservations[source.key]?.snapshot : undefined)
  const connector = useAgentConnectorMenu(node.regionId, surface ? addressableAgentSessionId(surface) : null, tab.id)
  const regionCount = Object.keys(tab.regions).length
  // 焦点是**一次**判定，两个消费者：CSS 类名（画环）与原生视图的让位量（browser 那格要按环宽内缩，
  // 否则窗口级层把环的三边物理盖掉）。见 region-focus.ts——分开各算一次时未聚焦的 browser 区
  // 也内缩，露出底下深色成了一圈无环的黑边。
  // 候选数一起喂进去：只有一格时环不表达任何选择，画出来就是整个界面镶一圈绿边。
  const focus = regionFocusExpression(retainedRegionId ?? tab.layout.activeRegionId, node.regionId, regionCount)
  const canClose = regionCount > 1

  // Every close surface reviews the same Main-owned frozen plan as the CLI.
  async function requestRegionClose(target?: WorkbenchViewTarget): Promise<void> {
    const presentation = target ?? browserPresentation
    const reference = presentation.reference
    const displayGroupId = reference?.groupId ?? groupId
    const pinned = presentation.surface === 'mote' ? actualDefaults.conversation : presentation.surface ? undefined : mote?.defaultConversation
    if (pinned && pinned.tabId === tab.id && pinned.regionId === node.regionId && displayGroupId &&
      motePinnedTab(pinned, reference?.displayWorkspaceId ?? tab.workspaceId, displayGroupId, tab.id)) {
      reportError(new Error('The main Agent conversation stays open here. Unset it in this Mote’s Profile → Quick mode before closing its Region.'), { kind: 'indeterminate' }); return
    }
    if (closingRegion) return
    setClosingRegion(true)
    try {
      const state = useAppStore.getState()
      const occurrences = Object.entries(state.layouts).flatMap(([displayWorkspaceId, layout]) => layout.groups.flatMap(group => group.tabOrder.includes(tab.id) ? [{ displayWorkspaceId, groupId: group.id }] : []))
      const matches = occurrences.filter(o => (!displayGroupId || o.groupId === displayGroupId) && (!reference || o.displayWorkspaceId === reference.displayWorkspaceId))
      if (matches.length !== 1) throw new Error('Choose this Region’s exact original display occurrence before closing it. Its content and resources are retained.')
      if (requiresSourceWorkbenchClose(state, tab.id, node.regionId)) {
        await sourceClose.request({ ...matches[0]!, tabId: tab.id, regionId: node.regionId }, 'region', 'Original workface')
        return
      }
      const record = await state.prepareWorkbenchClose({ target: { kind: 'region', ...matches[0]!, tabId: tab.id, regionId: node.regionId }, keepAgentSessions: false })
      const confirmation = preparedCloseConfirmation(record, useAppStore.getState())
      if (!confirmation) { await state.applyWorkbenchClose(record); return }
      const keep = lastViewCloseStops(confirmation) ? await state.prepareWorkbenchClose({ target: record.plan.target, keepAgentSessions: true }) : null
      if (keep && !samePreparedCloseReview(record, keep)) throw new Error('The draft or binding changed while preparing the close choices. Review this Region again.')
      setConfirmingClose({ confirmation, record, keep })
    } catch (error) { reportError(error) }
    finally { setClosingRegion(false) }
  }

  async function confirmRegionClose(keepAgentSessions: boolean): Promise<void> {
    if (closingRegion || !confirmingClose) return
    const original = confirmingClose, record = keepAgentSessions ? original.keep : original.record
    if (!record) return
    setConfirmingClose(null); setClosingRegion(true)
    try { await useAppStore.getState().applyWorkbenchClose(record) }
    catch (error) { reportError(error) }
    finally { setClosingRegion(false) }
  }
  const regionCloseCopy = confirmingClose ? lastViewCloseCopy(confirmingClose.confirmation, 'split') : null


  const sourceMember = useMemo(() => projectionSource && sourceSnapshot ? mountedSpaceRegions(sourceSnapshot).find(member => member.tab.tabId === projectionSource.tabId && member.region.regionId === projectionSource.regionId) : undefined,
    [projectionSource, sourceSnapshot])
  if (!surface) return null

  // 键盘打开这一格的右键菜单——补的是一个可达性缺口：纯键盘用户够不到右键，而 Radix 的 Trigger 只认
  // 真正的 `contextmenu` 事件，于是 promote / arrange 预设 / 均分 / move-to-workspace / split-left /
  // split-up 这些后端齐全的能力对纯键盘用户此前完全不可达。键盘流是「先用 Cmd+Alt+方向把焦点移到某格，
  // 再按 Shift+F10（或 Menu 键）」，所以这一格只需**可编程聚焦**、不必进 Tab 序——给整页每个分屏都塞
  // 一个 Tab 停靠点会把 Tab 序撑爆，而 Region 是容器不是控件。故 section 上是 `tabIndex={-1}`：
  // `element.focus()` 能聚焦、聚焦后能收到 keydown，但 Tab 键不会走到它。
  //
  // 命中就在**这一格自己**（event.currentTarget，即 Trigger 的 asChild 子元素）上合成一个 contextmenu
  // 事件，让 Radix 的 Trigger 按这一格的位置打开**同一个** RegionContextMenu——菜单里每一项一次性都拿到
  // 键盘路径，不必逐项补和弦（和弦已经很挤）。「这个键该不该开菜单」是纯谓词（opensContextMenuFromKeyboard，
  // 认 Shift+F10 与 Menu 键两种拼法；mac 上通行的是 Shift+F10）。本仓 renderToStaticMarkup 不跑 effect、
  // 也发不出 keydown，故这条接线由 AST 守（section 带 tabIndex/onKeyDown、handler 合成 contextmenu），
  // 判据本身由纯谓词层守。
  function openRegionMenuFromKeyboard(event: React.KeyboardEvent<HTMLElement>): void {
    if (!event.currentTarget.contains(event.target as Node)) return
    if (!opensContextMenuFromKeyboard(event)) return
    event.preventDefault()
    const region = event.currentTarget
    const rect = region.getBoundingClientRect()
    region.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      clientX: rect.left,
      clientY: rect.top
    }))
  }

  const selectFrameRegion = (target?: WorkbenchViewTarget, floating = false): void => {
    // The original native editor remains operable in a retained Mote slot.
    // Its unconfirmed address cannot turn that input into spatial navigation.
    if ((target?.projection ?? browserPresentation.projection)?.placementConfirmed === false) return
    if (target?.onSelectRegion) target.onSelectRegion(node.regionId)
    else if (!target && browserPresentation.onSelectRegion) browserPresentation.onSelectRegion(node.regionId)
    else if (!((target?.surface === 'survey' || !target && browserPresentation.survey) && surface?.kind === 'browser')) {
      const reference = target?.reference ?? browserPresentation.reference
      // An available original input does not confirm a spatial address. The
      // enclosing presentation keeps its notice and explicit location choices.
      if ((target?.surface ?? browserPresentation.surface) && !reference) return
      focusRegion(reference?.displayWorkspaceId ?? tab.workspaceId, tab.id, node.regionId,
        floating || target?.surface === 'mote' ? 'floating-pointer' : 'pointer', reference?.groupId)
    }
    const presentation = target?.surface ?? browserPresentation.surface
    const mainSurface = useAppStore.getState().mainSurface
    if (!floating && (mainSurface === 'workbench' || mainSurface === 'agents') &&
      (presentation === 'space' || presentation === 'focus' || !presentation)) {
      const reference = target?.reference ?? browserPresentation.reference
      const selectedGroupId = reference?.groupId ?? groupId
      if (selectedGroupId) revealSelectedFocusWorkface({ displayWorkspaceId: reference?.displayWorkspaceId ?? tab.workspaceId,
        groupId: selectedGroupId, tabId: tab.id, regionId: node.regionId })
    }
  }

  // A secondary Mote owns its local Region choice, independently of the retained Space.
  const focusForPresentation = (target?: WorkbenchViewTarget): RegionFocusExpression =>
    target?.surface === 'mote' && target.reference?.tabId === tab.id && Object.hasOwn(tab.regions, target.reference.regionId)
      ? regionFocusExpression(target.reference.regionId, node.regionId, regionCount) : focus

  const renderFrame = (content: ReactNode, target?: WorkbenchViewTarget): ReactNode => {
    const splitMenu = workbenchSplitMenuEntries({
      regionCount,
      split: (direction) => splitRegion(tab.workspaceId, tab.id, node.regionId, direction),
      arrange: (preset) => arrangeTabRegions(tab.workspaceId, tab.id, preset)
    })
    const surveyBrowser = surface.kind === 'browser' &&
      (target ? target.surface === 'survey' : browserPresentation.surface === 'survey' || browserPresentation.survey === true)
    return <RegionContextMenu connector={connector} tabId={tab.id}
      onOpenWindow={browserPresentation.reference ? () => void openWorkbenchWindow({ kind: 'region', displayWorkspaceId: browserPresentation.reference!.displayWorkspaceId, groupId: browserPresentation.reference!.groupId, tabId: tab.id, regionId: node.regionId }) : undefined}
      regionId={node.regionId}
      // 只有承载 Agent 的一格才有语义身份可寻址。这个判定跟 Tab 级的唯一 Agent 判定同源
      // （tab-control-handoff 的 addressableAgentSessionId），所以第六种载 Agent 的 kind 只在那里声明一次。
      agentSessionId={addressableAgentSessionId(surface)}
      writeClipboardText={async (text) => {
        await copyTextToClipboard(text, reportError)
      }}
      // 分屏落在**右键点中的这一格**上，不是「当前聚焦的那一格」。这正是这个菜单存在的理由
      // （见 RegionContextMenu 顶部注释）：Tab 条上那个 Split 下拉只能拿 activeSurface，于是
      // 想切旁边那一格时它切错格；这里 regionId 由右键事件本身给定，没有推断。
      splitMenu={surveyBrowser ? splitMenu.filter(entry => entry.kind === 'rearrange') : splitMenu}
      // 换位同样落在**右键点中的这一格**：swapMenu 列出这张 Tab 里除本格外的每一格，点了把两格
      // 在既有布局里对调（见 regionSwapMenuEntries 与 store.swapRegions）。只有一格时它自然为空，
      // 整节以缺席表达。regions 按 regionIds（布局叶子的左→右 / 上→下 视觉顺序）喂进去，而非
      // Object.values 的插入顺序——这样同名多格的编号（Terminal 1 / 2…）与用户眼里的位置对得上。
      swapMenu={regionSwapMenuEntries({
        regionId: node.regionId,
        regions: swapTargets,
        swap: (a, b) => swapRegions(tab.workspaceId, tab.id, a, b)
      })}
      // 「单独变成一个 tab」（#487）：把右键点中的这一格从本 Tab 摘出、单独成为一张新 Tab。只在多格时
      // 提供——只剩一格的 Tab 促升无意义（它已经就是一张 Tab），那时不传，菜单里这一项整段缺席。回调
      // 已把「哪一格」闭包进去，与分屏 / 换位同样落在右键点中的这一格上，没有推断。
      promote={
        regionCount > 1
          ? () => promoteRegionToTab(tab.workspaceId, tab.id, node.regionId)
          : undefined
      }
    >
    <section
      className={`${REGION_CLASS} ${focusForPresentation(target).className}`}
      data-workbench-region-id={node.regionId}
      data-window-leading-region={leading ? surface.kind : undefined}
      data-source-region={projectionSource ? mountedRegionKey(projectionSource.reference, projectionSource.tabId, projectionSource.regionId) : undefined}
      // tabIndex={-1}：可编程聚焦但不进 Tab 序（理由见 openRegionMenuFromKeyboard 上方注释）。
      tabIndex={-1}
      onKeyDown={openRegionMenuFromKeyboard}
      onPointerDown={(event) => {
        // A portal's React ancestor is not another occurrence of this DOM interaction.
        if (!event.currentTarget.contains(event.target as Node)) return
        // A Region portal keeps React ancestry. Survey browser input does not navigate Space;
        // the original floating pointer path still owns actual Mote/Agent/Terminal interaction.
        selectFrameRegion(target, Boolean(event.currentTarget.closest('[data-pmo-teams-topic-floating]')))
      }}
    >
      {sourceMember && source && surface.kind !== 'agent' ? <header className="ordinary-space-member__header"><MountedExecutionRelation member={sourceMember} target={source.target} />
        <details className="ordinary-space-member__reference"><summary>Original Source</summary><dl><dt>Source Runtime</dt><dd><code>{sourceMember.reference.runtimeId}</code></dd><dt>Region</dt><dd><code>{sourceMember.region.regionId}</code></dd></dl></details></header> : null}
      {content}
      {canClose && surface.kind !== 'browser' ? (
        <button
          type="button"
          className="workbench-region__close"
          title="Close split"
          aria-label="Close split"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            requestRegionClose()
          }}
        >
          <ThemeActionCloseIcon size={12} />
        </button>
      ) : null}

    </section>
    </RegionContextMenu>
  }
  return <>{leading && chrome?.target.kind === 'tab' ? <SpatialTabWindowTitle tab={tab} /> : null}
    {leading && chrome?.target.kind === 'region' ? <SpatialRegionWindowTitle title={swapTargets.find(row => row.regionId === node.regionId)?.label ?? null} /> : null}
    {connector.dialog}{renderFrame(
      <SessionRegionHost arrangement="columns" className="workbench-session-region-host">
        <SurfaceContent
          surface={surface}
          tabId={tab.id}
          groupId={groupId}
          surfaceVisible={surfaceVisible}
          nativeSurfacesVisible={nativeSurfacesVisible}
          interactiveResize={interactiveResize}
          headerPortalTargetId={headerPortalTargetId}
          focus={focus}
          focusForPresentation={focusForPresentation}
          browserFrame={renderFrame}
          primaryPresentationHostId={primaryPresentationHostId}
          onBrowserInputSelected={target => selectFrameRegion(target)}
          onBrowserRegionSplit={direction => splitRegion(tab.workspaceId, tab.id, node.regionId, direction)}
          onBrowserRegionClose={canClose ? requestRegionClose : undefined}
        />
      </SessionRegionHost>
  )}
      <ConfirmationDialog
        open={confirmingClose !== null}
        title={regionCloseCopy?.title ?? ''}
        description={regionCloseCopy?.description ?? ''}
        subject={surface.kind === 'file' ? surface.path : 'Split'}
        confirmLabel={regionCloseCopy?.confirmLabel ?? 'Close'}
        {...(regionCloseCopy?.secondaryLabel
          ? { secondaryLabel: regionCloseCopy.secondaryLabel, onSecondary: () => void confirmRegionClose(true) }
          : {})}
        busy={closingRegion}
        onCancel={() => !closingRegion && setConfirmingClose(null)}
        onConfirm={() => void confirmRegionClose(false)}
      />
      {sourceClose.dialog}
  </>
}

/** Thin leaf destinations: all actions/content remain with the original Region owner. */
function WorkbenchBrowserPresentationSlots({ tab, target, node, nodePath = '' }: { tab: WorkbenchTab; target: WorkbenchViewTarget; node: WorkbenchRegionLayoutNode; nodePath?: string }): ReactNode {
  return <WorkbenchSlotScope generation={node.type}>{node.type === 'leaf'
    ? tab.regions[node.regionId]?.kind === 'browser'
      ? <WorkbenchSlot id={workbenchBrowserStageHostId(target, node.regionId)} className="workbench-region-slot" data-browser-occurrence-slot={node.regionId} />
      : tab.regions[node.regionId]?.kind === 'agent'
        ? <WorkbenchSlot id={workbenchSessionStageHostId(target, node.regionId)} className="workbench-region-slot" data-session-occurrence-slot={node.regionId} />
        : <WorkbenchSlot unavailable={<div role="status" className="workbench-restore-notice">This Region remains in its original work surface. Simultaneous live display is not available yet.</div>} />
    : <WorkbenchRegionBranch className="workbench-browser-presentation-split"
      node={node} nodePath={nodePath} tab={tab} surfaceVisible={target.visible !== false}>
      <WorkbenchBrowserPresentationSlots tab={tab} target={target} node={node.first} nodePath={nodePath ? `${nodePath}.first` : 'first'} />
      <WorkbenchBrowserPresentationSlots tab={tab} target={target} node={node.second} nodePath={nodePath ? `${nodePath}.second` : 'second'} />
    </WorkbenchRegionBranch>}</WorkbenchSlotScope>
}

/** Project the Store's accepted ratio into the existing PanelGroup, leaving drag commits with its owner. */
function usePersistedSplitLayout(ratio: number, dragging: boolean, visible: boolean) {
  const groupRef = useRef<ImperativePanelGroupHandle>(null)
  // Showing a retained branch restores durable sizes after hidden local layout feedback.
  useLayoutEffect(() => {
    if (dragging) return
    const group = groupRef.current
    if (!group) return
    synchronizeSplitLayout(group, ratio)
  }, [ratio, dragging, visible])
  return groupRef
}

function WorkbenchRegionBranch({
  node,
  nodePath,
  tab,
  surfaceVisible,
  onDragging,
  className,
  children
}: {
  node: Extract<WorkbenchRegionLayoutNode, { type: 'split' }>
  nodePath: string
  tab: WorkbenchTab
  surfaceVisible: boolean
  onDragging?: (active: boolean) => void
  className?: string
  children: [ReactNode, ReactNode]
}) {
  const updateRegionSplitRatio = useAppStore.getState().updateRegionSplitRatio
  const [dragging, setDragging] = useState(false)
  useEffect(() => () => { if (dragging) onDragging?.(false) }, [dragging, onDragging])
  const commitRef = useRef((ratio: number) => (
    updateRegionSplitRatio(tab.workspaceId, tab.id, nodePath, ratio)
  ))
  commitRef.current = (ratio) => {
    if (surfaceVisible) updateRegionSplitRatio(tab.workspaceId, tab.id, nodePath, ratio)
  }
  const committerRef = useRef<SplitRatioCommitter | null>(null)
  if (committerRef.current === null) {
    committerRef.current = new SplitRatioCommitter(node.ratio, (ratio) => commitRef.current(ratio))
  }
  const committer = committerRef.current
  committer.synchronizePersistedRatio(node.ratio)
  const groupRef = usePersistedSplitLayout(node.ratio, dragging, surfaceVisible)
  return (
    <PanelGroup
      ref={groupRef}
      direction={node.direction}
      className={`workbench-region-split ${className ?? ''}`}
      onLayout={(sizes) => committer.observeLayout(sizes)}
    >
      <Panel defaultSize={node.ratio * 100} minSize={MIN_SPLIT_PERCENT}>
        {children[0]}
      </Panel>
      <WorkbenchSplitHandle
        className="workbench-region-resize-handle"
        group={groupRef} committer={committer} ratio={node.ratio}
        sourceKey={JSON.stringify([tab.workspaceId, tab.id, nodePath, node.direction, regionIds(node)])}
        disabled={!surfaceVisible}
        onDragging={(active) => {
          setDragging(active)
          onDragging?.(active)
        }}
      />
      <Panel defaultSize={(1 - node.ratio) * 100} minSize={MIN_SPLIT_PERCENT}>
        {children[1]}
      </Panel>
    </PanelGroup>
  )
}

function EmptyWorkbench({ onCreate, visible, tabGroupId, creationTarget }: { onCreate(): void; visible: boolean;
  tabGroupId: string; creationTarget?: { workspaceId: string; displayWorkspaceId: string; zoneId: string } | undefined }) {
  const mote = useContext(MoteWorkfaceContext)
  const source = useAppStore(state => originalSourceEntryForSelection(state))
  const bindings = useAppStore(state => mote ? state.spaceZoneBindings : null)
  const target = useMemo(() => mote && bindings ? topicSpaceIconTarget(mote.workspace, mote.topic, bindings) : null, [mote, bindings])
  const icon = useAppStore(state => target ? state.spaceObjectIcons[target.key] ?? null : null)
  if (!mote && !source?.target && creationTarget) return <NewTabSurface key={creationTarget.zoneId} tabGroupId={tabGroupId}
    visible={visible} creationTarget={creationTarget} />
  return <WorkbenchEmptyState name={mote?.topic.title} topicId={mote?.topic.id}
    identity={mote ? <SpaceObjectIcon kind="mote" name={mote.topic.title} manualIcon={icon} avatarObjectKey={target?.key}
      avatarWorkspaceId={mote.workspace.id} avatarTopicId={mote.topic.id} visible={visible} moteAvailability="no-agent" /> : undefined}
    heading={mote ? 'What’s on your mind?' : source?.target ? 'No original member is selected' : 'A fresh space to work'}
    description={mote ? 'A question, an idea, or your next task.' : source?.target ? 'Prepare new work in the original project without changing its Tabs or Regions before you start.' : 'Open a new Tab to get started.'}
    action={<Button type="button" variant="primary" aria-label={mote ? 'New discussion' : source?.target ? 'New work' : 'New Tab'}
      onClick={onCreate}><ThemeActionCreateTabIcon size={15} />{mote ? 'New discussion' : source?.target ? 'New work' : 'New Tab'}</Button>} />
}

function PaneGroup({
  group,
  workspaceId,
  layout,
  allLayout,
  splitTarget,
  surfaceVisible,
  nativeSurfacesVisible,
  interactiveResize,
  isRootLeaf,
  showWindowChrome = false,
  leadingChrome,
  presentationAction,
  viewHostPrefix,
  onNewTab,
  emptyZone = false,
  recoveryNotice
}: {
  group: TabGroup
  workspaceId: string
  layout: WorkspaceLayout
  /** Unprojected layout keeps Topic-hidden tabs mounted while the projected layout drives chrome. */
  allLayout: WorkspaceLayout
  splitTarget: SplitTarget | null
  surfaceVisible: boolean
  nativeSurfacesVisible: boolean
  interactiveResize: boolean
  isRootLeaf?: boolean
  showWindowChrome?: boolean
  leadingChrome?: ReactNode
  presentationAction?: ReactNode
  viewHostPrefix: string
  onNewTab(groupId: string): void
  emptyZone?: boolean
  recoveryNotice?: ((layout: 'inline' | 'surface') => ReactNode) | undefined
}) {
  const projection = useContext(WorkbenchProjectionContext)
  const mote = useContext(MoteWorkfaceContext)
  const tabsById = useAppStore(useShallow((state) => projection
    ? Object.fromEntries(group.tabOrder.flatMap(id => state.tabs[id] ? [[id, state.tabs[id]!]] : []))
    : workbenchDisplayTabs(state.tabs, workspaceId, allLayout)))
  const focusTabGroup = useAppStore.getState().focusTabGroup
  const activateTab = useAppStore.getState().activateTab
  const splitRegion = useAppStore.getState().splitRegion
  const arrangeTabRegions = useAppStore.getState().arrangeTabRegions
  const stopSession = useAppStore.getState().stopSession
  const [pendingStopSessionId, setPendingStopSessionId] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const agentStop = useSessionStop(surfaceVisible)
  const [stopFeedback, setStopFeedback] = useState<Exclude<SessionStopOutcome, { status: 'stopped' }> | null>(null)
  const stopElapsed = useSessionStopElapsed(stopping)
  const placed = useAppStore(state => workbenchDisplayGroupMatches(state.layouts[workspaceId], group.id))
  const { setNodeRef, isOver } = useDroppable({
    id: `pane:${group.id}`,
    disabled: projection?.placementConfirmed === false || Boolean(projection && !placed),
    data: { kind: 'pane', groupId: group.id } satisfies DropData
  })
  const orderedTabIds = useMemo(() => [...moteTabOrder(group.tabOrder, mote?.defaultConversation, workspaceId, group.id)],
    [group.tabOrder, mote?.defaultConversation, workspaceId, group.id])
  const tabs = orderedTabIds.flatMap((id) => (tabsById[id] ? [tabsById[id]] : []))
  const allGroup = allLayout.groups.find((candidate) => candidate.id === group.id)
  const bodyTabs = (allGroup?.tabOrder ?? group.tabOrder).flatMap((id) => (
    tabsById[id] ? [tabsById[id]] : []
  ))
  const activeTab = tabs.find((tab) => tab.id === group.activeTabId) ?? null
  const showEmptySpace = emptyZone && !activeTab
  const selectedZoneId = useAppStore(state => state.workbenchSpaceSelection?.workspaceId === workspaceId
    ? state.workbenchSpaceSelection.zoneId : null)
  const projectedZone = projection ? workbenchProjectionZone(projection) : undefined
  const emptyCreationTarget = projectedZone ? { workspaceId: projectedZone.workspaceId,
    displayWorkspaceId: workspaceId, zoneId: projectedZone.zoneId }
    : selectedZoneId ? { workspaceId, displayWorkspaceId: workspaceId, zoneId: selectedZoneId } : undefined
  const retainedSpatialFocus = useAppStore(state => state.retainedSpatialFocus)
  const focusMoved = retainedSpatialFocus?.displayWorkspaceId === workspaceId && layout.activeGroupId === group.id &&
    (!activeTab || !activeTab.regions[retainedSpatialFocus.regionId])
  // Pane 组的焦点环同样只在「有得选」时才有内容：不分屏时唯一那组铺满整个工作区且恒等于
  // activeGroupId，画出来就是整个界面镶一圈绿边（用户原话：「整个界面也有」）。
  //
  // 候选数取分屏树里的叶子数，不取 `layout.groups.length`：那张表里可以躺着**不在树里**的分组
  // （#312 的浮层形态），而它们不经这里渲染、屏幕上不是候选。数错了这个数就等于按一个看不见的
  // 东西决定看得见的环。
  const paneGroupFocus = paneGroupFocusClass(
    layout.activeGroupId,
    group.id,
    groupIds(layout.root).length
  )
  const retainedHere = retainedSpatialFocus?.displayWorkspaceId === workspaceId && retainedSpatialFocus.groupId === group.id &&
    retainedSpatialFocus.tabId === activeTab?.id
  const mainRegionId = useAppStore(state => showWindowChrome && state.workbenchSpaceSelection?.workspaceId === workspaceId &&
    state.workbenchSpaceSelection.groupId === group.id && state.workbenchSpaceSelection.tabId === activeTab?.id ? state.workbenchSpaceSelection.regionId : null)
  const activeRegionId = activeTab ? logicalRegionId(activeTab, mainRegionId ?? (retainedHere ? retainedSpatialFocus.regionId :
    projection?.selection.find(reference => reference.displayWorkspaceId === workspaceId && reference.groupId === group.id && reference.tabId === activeTab.id)?.regionId)) : null
  const activeSurface = activeTab && activeRegionId ? activeTab.regions[activeRegionId] : null
  // Route through isSessionSurface (SSOT in workbench-surface-kinds.ts). This site was invisible
  // to the exhaustiveness guard for months because it read `.kind` off a nullable receiver
  // (`WorkbenchSurface | null` from the ternary above) — the assignability check the guard used
  // rejected nullable Surface variants. Guard widened in the same commit; this call site is the
  // first-listed offender it caught. A sixth session-bearing kind now fails at
  // `isSessionSurface`'s exhaustive switch instead of silently being excluded here.
  const activeRuntimeSession = useAppStore((state) => activeSurface && isSessionSurface(activeSurface)
    ? sessionPresentationById(state.sessions).get(activeSurface.sessionId) ?? null
    : null)
  const conversationChrome = Boolean(mote && mote.presentation !== 'workface')
  const pendingStopSession = useAppStore((state) => pendingStopSessionId
    ? sessionPresentationById(state.sessions).get(pendingStopSessionId) ?? null
    : null)

  async function confirmStop(): Promise<void> {
    if (!pendingStopSessionId || stopping) return
    const sessionId = pendingStopSessionId
    setStopping(true)
    setStopFeedback(null)
    try {
      const outcome = await stopSession(sessionId)
      // Success closes quietly. Anything else keeps the dialog with what happened and the action that works.
      if (outcome.status === 'stopped') setPendingStopSessionId(null)
      else setStopFeedback(outcome)
    } finally {
      setStopping(false)
    }
  }

  const createTabAction = <button type="button" className="pane-action"
    disabled={projection?.placementConfirmed === false}
    onPointerDown={event => event.stopPropagation()} onClick={() => onNewTab(group.id)}
    title={mote ? 'New discussion' : 'New tab'} aria-label={mote ? 'New discussion' : 'New Tab'}>
    <ThemeActionCreateTabIcon size={13} />
  </button>
  const tabNavigation = <SortableContext items={orderedTabIds} strategy={horizontalListSortingStrategy}>
    <WorkbenchTabStrip visible={surfaceVisible && !conversationChrome} activeTabId={group.activeTabId} tabIds={orderedTabIds}
      trailingAction={mote && !showEmptySpace ? createTabAction : undefined}>{tabs.map(tab => <SortableWorkbenchTab key={tab.id} tab={tab} group={group} workspaceId={workspaceId} visible={surfaceVisible} />)}</WorkbenchTabStrip>
  </SortableContext>

  return (
    <section
      ref={setNodeRef}
      className={`pane-group ${isRootLeaf ? 'pane-group--root' : ''} ${conversationChrome ? 'pane-group--mote-conversation' : ''} ${paneGroupFocus} ${
        isOver ? 'pane-group--drop-over' : ''
      }`}
      data-pane-group-id={group.id}
      onPointerDown={() => mote?.floating ? undefined : projection ? activeTab && selectWorkbenchProjectionTab(projection, group.id, activeTab,
        projection.selection.find(reference => reference.displayWorkspaceId === workspaceId && reference.groupId === group.id && reference.tabId === activeTab.id)?.regionId)
        : focusTabGroup(workspaceId, group.id)}
    >
      <header hidden={conversationChrome} className={`pane-tabbar ${isRootLeaf ? 'pane-tabbar--root' : ''} ${showWindowChrome ? 'pane-tabbar--chrome-owner' : ''}`}>

        <div className="pane-tabbar__workface" hidden={conversationChrome} inert={conversationChrome}>
        {showWindowChrome
          ? surfaceVisible && !conversationChrome && <TopRowLeadingChrome />
          : leadingChrome}
        {tabNavigation}
        <div className="pane-tabbar__actions">

          {layout.activeGroupId === group.id ? presentationAction : null}
          {activeRuntimeSession && canStopSessionRun(activeRuntimeSession) ? (
            <button
              type="button"
              className="pane-action pane-action--stop"
              title="Stop Run"
              aria-label={`Stop Run ${activeRuntimeSession.label}`}
              onClick={event => {
                if (activeRuntimeSession.kind === 'agent') agentStop.requestStop({ id: activeRuntimeSession.id,
                  hostId: activeRuntimeSession.control.hostId, control: activeRuntimeSession.control }, activeRuntimeSession.label, event.currentTarget)
                else { setStopFeedback(null); setPendingStopSessionId(activeRuntimeSession.id) }
              }}
            >
              <ThemeActionStopIcon size={12} />
            </button>
          ) : null}
          <PaneSplitMenu
            disabled={!activeTab || !activeSurface}
            regionCount={activeTab ? Object.keys(activeTab.regions).length : 0}
            onSplit={(direction) => {
              if (activeTab && activeSurface) {
                splitRegion(activeTab.workspaceId, activeTab.id, activeSurface.regionId, direction)
              }
            }}
            onArrange={(mode) => {
              if (activeTab) arrangeTabRegions(activeTab.workspaceId, activeTab.id, mode)
            }}
          />
          {!mote ? createTabAction : null}
        </div>
        </div>
      <div className="service-disclosure-home" data-workbench-moved-focus={focusMoved ? '' : undefined}>
        <ServiceWindowNotice disclosure={{ scope: JSON.stringify(['local:focus-moved', workspaceId, group.id]),
          id: 'focus-moved', occurrence: JSON.stringify(retainedSpatialFocus), cause: 'focused-region-moved', visible: surfaceVisible }}
          notice={focusMoved ? { kind: 'indeterminate', notice: {
          step: 'Focused Agent moved in the background',
          mode: 'The remaining Regions stay visible; no replacement Agent is selected.',
          restore: 'Choose a Region, a Tab, or a new Tab to change focus.'
        } } : null} />
      </div>
      </header>
      <div className="pane-content">
      <div className="pane-body" key="original-body">
        {activeTab || showEmptySpace ? recoveryNotice?.('inline') : null}
        <div className="pane-body__content">
        {!activeTab && !showEmptySpace ? recoveryNotice?.('surface') : null}
        {bodyTabs.length > 0 && !group.activeTabId && !showEmptySpace && !recoveryNotice ? <SurfaceState
          title={mote ? 'Original discussions retained' : 'Choose a Tab'}
          description={mote ? 'The last Agent location is not confirmed yet. Your original Tabs remain available above.' : 'Select a Tab above to display it here.'} /> : null}
        {showEmptySpace ? <EmptyWorkbench visible={surfaceVisible} tabGroupId={group.id}
          creationTarget={emptyCreationTarget} onCreate={() => onNewTab(group.id)} /> : null}
        {/* 每个 Tab 都留在 DOM 里，不活动的靠 CSS 隐藏。
            此前这里只挂 activeTab，"不可见"实现为"不渲染"——切走即卸载整棵子树，xterm 实例
            随之销毁；切回时 TerminalView 的 hydrating 从 true 起步，必然重放全部 scrollback，
            于是每一次切 Tab / 切 Topic 都亮一遍 "Restoring terminal…"。
            实例活着就没有东西需要恢复，所以修法在保住实例，而不是把重放做快。
            隐藏格必须 absolute 定位：留在文档流里的隐藏子树仍会参与布局，把活动格挤变形。 */}
        {bodyTabs.length > 0 ? bodyTabs.map((tab) => (
          <div
            className="pane-body__region"
            key={tab.id}
            // display:none 会让隐藏格测不到尺寸；这里用 visibility+inert，几何仍在，
            // 切回时不需要重新 fit 一次才显示对的行列数。
            data-active={tab.id === group.activeTabId ? 'true' : 'false'}
            // 隐藏的格子退出可交互树：它仍在 DOM 里，但不该被 Tab 键走到、不该被搜索命中。
            inert={tab.id !== group.activeTabId}
          >
            <WorkbenchSlot id={workbenchProjectionSlotId(viewHostPrefix, { displayWorkspaceId: workspaceId, groupId: group.id, tabId: tab.id })}
              data-workbench-tab-id={tab.id} data-workbench-group-id={group.id} className="workbench-tab-slot">
              {projection && group.activeTabId === tab.id && projection.unsupportedTabIds.has(tab.id)
                ? <div role="status" className="workbench-restore-notice">This exact Tab is selected in more than one Group. Simultaneous live display is not available; its original content and references are kept.</div> : null}
              {!projection && tab.workspaceId !== workspaceId && group.activeTabId === tab.id && workbenchDisplayOccurrenceAmbiguous(layout, group.id, tab.id)
                ? <div role="status" className="workbench-restore-notice">Original Tab retained · Select this exact Group to display its existing View here.</div> : null}
            </WorkbenchSlot>
          </div>
        )) : !focusMoved && !showEmptySpace && !recoveryNotice ? (
          projection ? <div role="status" className="workbench-restore-notice">Select a Tab in this Zone to display its original content.</div>
            : <NewTabSurface tabGroupId={group.id} visible={surfaceVisible}
              {...(group.tabOrder.length === 0 ? { emptyGroupWorkspaceId: workspaceId } : {})} />
        ) : null}
        </div>
      </div>
      </div>
      {agentStop.dialog}
      <ConfirmationDialog
        open={pendingStopSessionId !== null}
        title={stopFeedback?.status === 'unconfirmed' ? 'Stop not confirmed' : stopFeedback?.status === 'run-changed' ? 'Run changed'
          : `Stop this ${pendingStopSession?.kind === 'terminal' ? 'terminal' : 'agent'} Run?`}
        description={stopFeedback ? stopFeedback.action : 'This immediately stops the underlying Run for every open View.'}
        subject={pendingStopSession?.label ?? 'Run'}
        confirmLabel={stopFeedback?.status === 'unconfirmed' ? 'Continue Stop' : stopFeedback?.status === 'run-changed' ? 'Stop current Run' : 'Stop Run'}
        intent={stopFeedback?.status === 'unconfirmed' ? 'neutral' : 'danger'}
        busy={stopping}
        feedback={stopElapsed || stopFeedback ? <div className="confirmation-dialog__description" role="status" data-session-stop-status="">
          {stopElapsed ? <p data-session-stop-elapsed="">Stopping · {stopElapsed}</p> : null}
          {stopFeedback ? <p>{stopFeedback.message}</p> : null}
        </div> : undefined}
        onCancel={() => { if (!stopping) { setPendingStopSessionId(null); setStopFeedback(null) } }}
        onConfirm={() => void confirmStop()}
      />
      {splitTarget?.groupId === group.id ? (
        <div className={`pane-drop-overlay pane-drop-overlay--${splitTarget.direction}`}>
          <span>New split</span>
        </div>
      ) : null}
    </section>
  )
}

function SplitNode({
  node,
  nodePath,
  workspaceId,
  layout,
  allLayout,
  splitTarget,
  surfaceVisible,
  nativeSurfacesVisible,
  interactiveResize = false,
  isRootLeaf = false,
  showWindowChrome = false,
  leadingChrome,
  presentationAction,
  viewHostPrefix,
  onNewTab,
  emptyZone = false,
  recoveryNotice
}: {
  node: TabGroupLayoutNode
  nodePath: string
  workspaceId: string
  layout: WorkspaceLayout
  allLayout: WorkspaceLayout
  splitTarget: SplitTarget | null
  surfaceVisible: boolean
  nativeSurfacesVisible: boolean
  interactiveResize?: boolean
  isRootLeaf?: boolean
  showWindowChrome?: boolean
  leadingChrome?: ReactNode
  presentationAction?: ReactNode
  viewHostPrefix: string
  onNewTab(groupId: string): void
  emptyZone?: boolean
  recoveryNotice?: ((layout: 'inline' | 'surface') => ReactNode) | undefined
}) {
  if (node.type === 'leaf') {
    const group = layout.groups.find((candidate) => candidate.id === node.groupId)
    return <WorkbenchSlotScope generation={group ? 'group' : 'empty'}>{group ? (
      <PaneGroup
        group={group}
        workspaceId={workspaceId}
        layout={layout}
        allLayout={allLayout}
        splitTarget={splitTarget}
        surfaceVisible={surfaceVisible}
        nativeSurfacesVisible={nativeSurfacesVisible}
        interactiveResize={interactiveResize}
        isRootLeaf={isRootLeaf}
        showWindowChrome={showWindowChrome}
        leadingChrome={leadingChrome}
        presentationAction={presentationAction}
        viewHostPrefix={viewHostPrefix}
        onNewTab={onNewTab}
        emptyZone={emptyZone}
        recoveryNotice={recoveryNotice}
      />
    ) : null}</WorkbenchSlotScope>
  }
  return (
    <WorkbenchSlotScope generation="split"><SplitBranch
      node={node}
      nodePath={nodePath}
      workspaceId={workspaceId}
      layout={layout}
      allLayout={allLayout}
      splitTarget={splitTarget}
      surfaceVisible={surfaceVisible}
      nativeSurfacesVisible={nativeSurfacesVisible}
      interactiveResize={interactiveResize}
      showWindowChrome={showWindowChrome}
      leadingChrome={leadingChrome}
      presentationAction={presentationAction}
      viewHostPrefix={viewHostPrefix}
      onNewTab={onNewTab}
      emptyZone={emptyZone}
      recoveryNotice={recoveryNotice}
    /></WorkbenchSlotScope>
  )
}

function SplitBranch({
  node,
  nodePath,
  workspaceId,
  layout,
  allLayout,
  splitTarget,
  surfaceVisible,
  nativeSurfacesVisible,
  interactiveResize,
  showWindowChrome,
  leadingChrome,
  presentationAction,
  viewHostPrefix,
  onNewTab,
  emptyZone = false,
  recoveryNotice
}: {
  node: Extract<TabGroupLayoutNode, { type: 'split' }>
  nodePath: string
  workspaceId: string
  layout: WorkspaceLayout
  allLayout: WorkspaceLayout
  splitTarget: SplitTarget | null
  surfaceVisible: boolean
  nativeSurfacesVisible: boolean
  interactiveResize: boolean
  showWindowChrome: boolean
  leadingChrome?: ReactNode
  presentationAction?: ReactNode
  viewHostPrefix: string
  onNewTab(groupId: string): void
  emptyZone?: boolean
  recoveryNotice?: ((layout: 'inline' | 'surface') => ReactNode) | undefined
}) {
  const projection = useContext(WorkbenchProjectionContext)
  const original = useAppStore(state => state.layouts[workspaceId])
  const originalPath = useMemo(() => original ? workbenchProjectionSplitPath(original.root, node) : null, [original?.root, node])
  const localKey = JSON.stringify([node.direction, groupIds(node)])
  const [localRatio, setLocalRatio] = useState<{ key: string; ratio: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const terminalResizeSuspended = interactiveResize || dragging
  const commitRef = useRef<(ratio: number) => void>(() => {})
  commitRef.current = (ratio) => {
    if (!surfaceVisible || projection?.placementConfirmed === false) return
    const state = useAppStore.getState(), current = state.layouts[workspaceId]
    const path = current ? workbenchProjectionSplitPath(current.root, node) : null
    if (path !== null) state.updateSplitRatio(workspaceId, path, ratio)
    else setLocalRatio({ key: localKey, ratio })
  }
  // 缺失 / 非有限 / 越界的比例只在这里判一次。`?? 0.5` 曾在本组件手抄四份，而它防的是「可能缺 ratio
  // 的历史持久化数据」——#552 坐实了那道防线接不住 NaN（`??` 只认 null/undefined），而 NaN 恰恰是
  // 上游归一化把缺失值算出来的东西。改成走 clampSplitRatio 后三种坏取值同一个出口，见它的注释。
  const ratio = clampSplitRatio(originalPath === null && localRatio?.key === localKey ? localRatio.ratio : node.ratio)
  const committerRef = useRef<SplitRatioCommitter | null>(null)
  if (committerRef.current === null) {
    committerRef.current = new SplitRatioCommitter(ratio, (value) => commitRef.current(value))
  }
  const committer = committerRef.current
  committer.synchronizePersistedRatio(ratio)
  const groupRef = usePersistedSplitLayout(ratio, dragging, surfaceVisible)
  return (
    <PanelGroup
      ref={groupRef}
      direction={node.direction}
      className="pane-split"
      onLayout={(sizes) => committer.observeLayout(sizes)}
    >
      <Panel defaultSize={ratio * 100} minSize={MIN_SPLIT_PERCENT}>
        <SplitNode
          node={node.first}
          nodePath={nodePath ? `${nodePath}.first` : 'first'}
          workspaceId={workspaceId}
          layout={layout}
          allLayout={allLayout}
          splitTarget={splitTarget}
          surfaceVisible={surfaceVisible}
          nativeSurfacesVisible={nativeSurfacesVisible}
          interactiveResize={terminalResizeSuspended}
          showWindowChrome={showWindowChrome}
          leadingChrome={leadingChrome}
          presentationAction={presentationAction}
          viewHostPrefix={viewHostPrefix}
          onNewTab={onNewTab}
          emptyZone={emptyZone}
          recoveryNotice={recoveryNotice}
        />
      </Panel>
      <WorkbenchSplitHandle
        className="pane-resize-handle"
        group={groupRef} committer={committer} ratio={ratio}
        sourceKey={JSON.stringify([workspaceId, nodePath, viewHostPrefix, projection?.presentationId, node.direction, groupIds(node)])}
        disabled={!surfaceVisible || projection?.placementConfirmed === false}
        onDragging={(active) => {
          setDragging(active)
        }}
      />
      <Panel defaultSize={(1 - ratio) * 100} minSize={MIN_SPLIT_PERCENT}>
        <SplitNode
          node={node.second}
          nodePath={nodePath ? `${nodePath}.second` : 'second'}
          workspaceId={workspaceId}
          layout={layout}
          allLayout={allLayout}
          splitTarget={splitTarget}
          surfaceVisible={surfaceVisible}
          nativeSurfacesVisible={nativeSurfacesVisible}
          interactiveResize={terminalResizeSuspended}
          showWindowChrome={false}
          presentationAction={presentationAction}
          viewHostPrefix={viewHostPrefix}
          onNewTab={onNewTab}
          emptyZone={emptyZone}
        />
      </Panel>
    </PanelGroup>
  )
}

function dragPoint(event: DragMoveEvent): { x: number; y: number } | null {
  // 与常见 tab 拖拽实现的 pointer lane 一样，Drop Zone 必须跟真实指针而不是 DragOverlay
  // 的中心点；从 Tab 边缘起拖时两者会相差半个 Tab，最右侧因此可能越出 viewport。
  const activator = event.activatorEvent
  if (activator instanceof PointerEvent || activator instanceof MouseEvent) {
    return { x: activator.clientX + event.delta.x, y: activator.clientY + event.delta.y }
  }
  return null
}

function splitTargetAtPoint(point: { x: number; y: number }): SplitTarget | null {
  const pane = document
    .elementsFromPoint(point.x, point.y)
    .map((element) => element.closest<HTMLElement>('[data-pane-group-id]'))
    .find(Boolean)
  if (!pane) return null
  const rect = pane.getBoundingClientRect()
  const direction = resolvePaneColumnEdgeZone(rect, point)
  return direction ? { groupId: pane.dataset.paneGroupId!, direction } : null
}

function RetainedWorkbenchNotice({ workspaceId, targetTabId, available, visible, active = true, issues = [] }: {
  workspaceId: string; targetTabId: string; available: boolean; visible: boolean; active?: boolean; issues?: readonly string[]
}) {
  const presented = useRef(false)
  if (active) presented.current = true
  if (!presented.current) return null
  // Keep this same disclosure after a confirmed choice, just like its original
  // workface. A later unknown address reopens it without replacing its controls.
  return <div hidden={!active}>
    <ServiceWindowNotice disclosure={{ scope: JSON.stringify(['local:retained-tab', workspaceId, targetTabId]),
      id: 'retained-tab', occurrence: targetTabId, cause: 'placement-unconfirmed', visible: visible && active }}
      notice={{ kind: 'indeterminate', notice: {
        step: 'Original Tab retained', mode: `${available ? 'Its original content is kept here. Its Group placement is not confirmed.'
          : 'The saved Tab is not currently available. Its reference and your existing Sessions are kept.'}${issues.length ? ' ' + issues.join(' ') : ''}`,
        restore: 'Choose an existing Tab, or reopen its original location in Space.'
      } }} />
  </div>
}

/** The retained resource choice can close its exact saved entity when it is unplaced. */
function UnplacedWorkbenchTab({ tab, onSelect }: { tab: WorkbenchTab; onSelect(): void }) {
  const noteName = useTabNoteName(tab)
  const sessions = useWorkbenchTabSessions(tab)
  const metadata = useWorkbenchTabNameMetadata(tab)
  const names = useWorkbenchTabRecord('agentNames', tab)
  const timelines = useWorkbenchTabRecord('timelines', tab)
  const name = workbenchTabDisplayName(tab, sessions, names, timelines, metadata, noteName)
  const layouts = useAppStore(state => state.layouts)
  const closable = useMemo(() => unplacedWorkbenchCloseTarget(useAppStore.getState(), tab.id) !== null, [layouts, tab])
  const close = useWorkbenchTabsClose()
  return <><button type="button" className="workbench-tab" data-workbench-tab-id={tab.id}
    title={`Choose location · ${name}`} onClick={onSelect}><span className="workbench-tab__label">{name}</span>
    {closable ? <span role="button" tabIndex={0} className="workbench-tab__close" title={`Close ${name}`} aria-label={`Close ${name}`}
      onClick={event => { event.stopPropagation(); void close.requestUnplacedTab(tab.id, name) }}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); void close.requestUnplacedTab(tab.id, name) }
      }}><ThemeActionCloseIcon size={11} /></span> : null}</button>{close.dialog}</>
}

/** The shared owner keeps an unplaced original View and every explicit navigation choice. */
function RetainedWorkbenchTab({ workspaceId, tabs, layout, original, targetTabId, viewHostPrefix, visible, presentationAction, onRecoverTab, onNewTab, topicId }: {
  workspaceId: string
  tabs: Readonly<Record<string, WorkbenchTab>>; layout: WorkspaceLayout | undefined
  original: WorkbenchTab | undefined; targetTabId: string | undefined; viewHostPrefix: string; visible: boolean
  presentationAction?: ReactNode
  onRecoverTab?: ((tabId: string) => void) | undefined
  topicId?: string | undefined
  onNewTab?: ((groupId: string) => void) | undefined
}) {
  const mote = useContext(MoteWorkfaceContext)
  const visibleGroups = layout ? new Set(groupIds(layout.root)) : new Set<string>()
  const belongs = (tab: WorkbenchTab | undefined) => tab?.workspaceId === workspaceId &&
    (!(topicId ?? mote?.topic.id) || tab.topicId === (topicId ?? mote?.topic.id))
  const groups = layout?.groups.filter(group => visibleGroups.has(group.id))
    .map(group => ({ ...group, tabOrder: group.tabOrder.filter(id => belongs(tabs[id])) }))
    .filter(group => group.tabOrder.length > 0) ?? []
  const placedIds = new Set(groups.flatMap(group => group.tabOrder))
  const unplaced = Object.values(tabs).filter(tab => belongs(tab) && !placedIds.has(tab.id))
  const tabIds = [...unplaced.map(tab => tab.id), ...placedIds]
  const creationGroup = groups.find(group => group.id === layout?.activeGroupId) ?? (groups.length === 1 ? groups[0] : undefined)
  return <>
    <header className="pane-tabbar pane-tabbar--root">
      <WorkbenchTabStrip visible={visible} activeTabId={null} tabIds={tabIds}
        trailingAction={mote && onNewTab && creationGroup ? <button type="button" className="pane-action" aria-label="New discussion" title="New discussion"
          onClick={() => onNewTab(creationGroup.id)}><ThemeActionCreateDiscussionIcon size={13} /></button> : undefined}>
        {unplaced.map(tab => <UnplacedWorkbenchTab key={tab.id} tab={tab} onSelect={() => onRecoverTab?.(tab.id)} />)}
        {groups.map(group => <SortableContext key={group.id} items={group.tabOrder} strategy={horizontalListSortingStrategy}>
          {group.tabOrder.map(id => <SortableWorkbenchTab key={id} workspaceId={workspaceId} tab={tabs[id]!}
            group={{ ...group, activeTabId: null }} visible={visible} />)}
        </SortableContext>)}
      </WorkbenchTabStrip>
      <div className="pane-tabbar__actions">{presentationAction}</div>
    </header>
    <div className="pane-content"><div className="pane-body">
      {!layout ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
        step: 'Original discussions retained', mode: 'Their display layout is not confirmed yet.',
        restore: 'Inspect an original Tab above, or reopen this Mote in Space.'
      } }} /> : null}
      {targetTabId ? <RetainedWorkbenchNotice workspaceId={workspaceId} targetTabId={targetTabId} available={Boolean(original)} visible={visible} /> : null}
      <WorkbenchSlot id={original ? `${viewHostPrefix}:${targetTabId}` : undefined} data-workbench-tab-id={targetTabId} className="workbench-tab-slot"
        unavailable={mote ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: { step: 'Original discussions retained',
          mode: 'Their last Agent location is not confirmed yet.', restore: 'The original Tabs remain available above.' } }} />
        : <div className="pane-state"><strong>Choose a Tab</strong><span>Your existing work surfaces remain available.</span></div>} />
    </div></div>
  </>
}

type WorkbenchContentHostProps = {
  workspaceId: string
  tab: WorkbenchTab
  targets: readonly WorkbenchViewTarget[]
  homeId: string
  targetId: string | null
  tabProjection: WorkbenchViewTarget | undefined
  regionTarget: WorkbenchViewTarget | undefined
  tabDetached: boolean
  reference: WorkbenchViewTarget['reference']
  retainedRegionId: string | null
  groupId: string | undefined
  tabVisible: boolean
  nativeSurfacesVisible: boolean
  interactiveResize: boolean
  showBorrowedNotice: boolean
  missingPlacement: boolean
  onBrowserControlConfirmation: BrowserControlConfirmation | undefined
}

/** One retained Tab owns its content and context values; unrelated Tabs keep the same tree. */
export function WorkbenchSecondaryView({ target, children }: { target: WorkbenchViewTarget; children: ReactNode }) {
  const presented = useRef(false)
  if (target.visible !== false) presented.current = true
  // A never-shown placeholder is not a committed reading View. Once shown,
  // keep this exact host while hidden, including inactive recovery/preview UI.
  if (!presented.current) return null
  return <StableWorkbenchView homeId={`${target.hostId}:parked`} targetId={target.hostId}
    active={target.active} visible={target.visible !== false} surface={target.surface} moteInputIntent={target.moteInputIntent} moteContextKey={target.moteContextKey}
    retainedRegionId={target.reference!.regionId} reference={target.reference} projection={target.projection} returnSelection={target.returnSelection}>{children}</StableWorkbenchView>
}

const WorkbenchContentHost = memo(function WorkbenchContentHost({ workspaceId, tab, targets, homeId, targetId,
  tabProjection, regionTarget, tabDetached, reference, retainedRegionId, groupId, tabVisible,
  nativeSurfacesVisible, interactiveResize, showBorrowedNotice, missingPlacement, onBrowserControlConfirmation
}: WorkbenchContentHostProps) {
  const windowTargets = useContext(WorkbenchWindowTargetsContext)
  const primaryHostId = targetId ?? homeId
  // While the whole Tab is in its window, this Region projection carries the
  // window notice. Native stage and input routing stay with the original Tab.
  const windowNoticeProjection = tabDetached ? regionTarget : undefined
  const contentTargets = windowNoticeProjection ? targets.filter(target => target !== windowNoticeProjection) : targets
  const secondaryTargets = contentTargets.filter(target => target.hostId !== primaryHostId && target.hostId !== regionTarget?.hostId && target.reference)
  const claimedDestinations = new Set(secondaryTargets.map(target => target.hostId))
  if (regionTarget) claimedDestinations.add(regionTarget.hostId)
  return <WorkbenchBrowserTargetsContext.Provider value={contentTargets}>
        {secondaryTargets.map(target =>
          <WorkbenchSecondaryView key={target.hostId} target={target}>
            <WorkbenchBrowserPresentationSlots tab={tab} target={target} node={target.projection?.entity.kind === 'region' ? { type: 'leaf', regionId: target.projection.entity.regionId } : tab.layout.root} />
          </WorkbenchSecondaryView>)}
        <StableWorkbenchView homeId={homeId} targetId={targetId} primaryTabId={tab.id}
          claimedDestinations={claimedDestinations}
          windowTarget={windowTargets.find(({ target }) => target?.kind === 'tab' && target.tabId === tab.id)?.target ?? undefined}
          windowNoticeProjection={windowNoticeProjection}
          active={tabProjection?.active ?? true}
          visible={tabVisible}
          surface={tabProjection?.surface} returnSelection={tabProjection?.returnSelection} moteInputIntent={tabProjection?.moteInputIntent} moteContextKey={tabProjection?.moteContextKey}
          survey={tabProjection?.surface === 'survey'} controlsOpen={tabProjection?.controlsOpen ?? false}
          onBrowserControlConfirmation={onBrowserControlConfirmation}
          homeNotice={tabProjection && showBorrowedNotice ? <div data-workbench-borrowed-view-notice>
            <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
              step: tabProjection.surface === 'focus' ? 'Selected View is in Focus' : tabProjection.surface === 'survey' ? 'Selected View is in Survey' : 'Selected View is in Mote',
              mode: tabProjection.surface === 'focus' || tabProjection.surface === 'survey'
                ? 'This Tab is selected here. Its original View remains in the named presentation.'
                : 'This Tab is selected here. Its original View remains in the floating window.',
              restore: tabProjection.surface === 'focus' ? 'Close Focus workspace to return this View to Space.'
                : tabProjection.surface === 'survey' ? 'Return to Space to see the original View.' : 'Close Mote to return this View to Space.'
            } }} />
          </div> : undefined}
          onSelectRegion={tabProjection?.onSelectRegion}
          projection={tabProjection?.projection}
          reference={reference}
          retainedRegionId={retainedRegionId}>
          {missingPlacement ? <ServiceWindowNotice
            disclosure={{ scope: JSON.stringify(['local:retained-tab-placement', workspaceId, tab.id]), id: 'tab-placement',
              occurrence: tab.id, cause: 'placement-unconfirmed', visible: tabVisible }}
            notice={{ kind: 'indeterminate', notice: { step: 'Original display location unconfirmed',
              mode: 'The original Tab and Regions remain available. Group placement is not confirmed.',
              restore: 'Choose its original location in Space to restore placement-dependent actions.' } }} /> : null}
          <WorkbenchRegionTree
            tab={tab} groupId={groupId} regionTarget={windowNoticeProjection ? undefined : regionTarget}
            headerPortalTargetId={null}
            surfaceVisible={tabVisible}
            nativeSurfacesVisible={nativeSurfacesVisible}
            interactiveResize={interactiveResize}
          />
        </StableWorkbenchView>
        </WorkbenchBrowserTargetsContext.Provider>
}, (previous, next) => {
  const keys = Object.keys(next) as (keyof WorkbenchContentHostProps)[]
  return keys.length === Object.keys(previous).length && keys.every(key => Object.hasOwn(previous, key) &&
    (key === 'reference' && previous.reference && next.reference
      ? sameWorkbenchProjectionSelection(previous.reference, next.reference) : Object.is(previous[key], next[key])))
})

export function WorkspaceWorkbench({
  workspaceId,
  interactiveResize = false,
  visible: requestedVisible = true,
  topicId,
  topicIsolation = 'default',
  viewOwnership = 'owner',
  viewHostPrefix = 'workbench-tab-slot',
  viewTargets,
  windowTargets = EMPTY_WINDOW_TARGETS,
  onBrowserControlConfirmation,
  retainedTabId,
  onTabSelect,
  onRecoverTab,
  onCreateTab,
  projection,
  leadingChrome,
  presentationAction,
  projectionHeader
}: {
  workspaceId: string
  interactiveResize?: boolean
  /** Optional explicit Topic projection used by product-owned surfaces such as PMO teams topic. */
  topicId?: string
  topicIsolation?: 'default' | 'bound-only'
  /**
   * Whether this window-level Workbench slot is currently on screen. The slot stays mounted while
   * false so SessionPane/xterm/ctxmux attachments survive Workspace navigation; native surfaces use
   * this seam to stop fit/bounds work until the slot is visible again.
  */
  visible?: boolean
  /** Projection chrome supplies slots; the window registry remains the single View owner. */
  viewOwnership?: 'owner' | 'projection'
  viewHostPrefix?: string
  /** Explicit visible destinations move existing Tab contents without mounting another tree. */
  viewTargets?: WorkbenchViewTargets | undefined
  /** Native window intent retains the original content without claiming a main-surface slot. */
  windowTargets?: readonly WorkbenchWindowTarget[] | undefined
  onBrowserControlConfirmation?: BrowserControlConfirmation | undefined
  /** Select within projection chrome without changing the durable main workface. */
  retainedTabId?: string | undefined
  /** Explicit navigation inside this projection may retain its own selected Tab. */
  onTabSelect?: ((tabId: string, groupId?: string, displayWorkspaceId?: string) => void) | undefined
  /** Explicit recovery choice; ordinary Native focus remains entity-only. */
  onRecoverTab?: ((tabId: string) => void) | undefined
  onCreateTab?: ((groupId: string) => void) | undefined
  /** Controlled exact Zone projection; the original workface keeps entity/content ownership. */
  projection?: WorkbenchProjection | undefined
  /** Surface chrome follows the same first-Pane path without taking content ownership. */
  leadingChrome?: ReactNode
  /** One host action in the active Pane header; original content and controls stay shared. */
  presentationAction?: ReactNode
  /** Optional chrome for an exact Region; its original content slot remains unchanged. */
  projectionHeader?: ReactNode
}) {
  useWorkbenchWindowRevision()
  const moteContext = useContext(MoteWorkfaceContext)
  const visible = requestedVisible && moteContext?.bodyVisible !== false
  const source = useAppStore(state => originalSourceEntryForSelection(state, workspaceId))
  const sourceObservation = useAppStore(state => source ? state.mountedSpaceObservations[source.key] : undefined)
  useSpaceSourceReader(source?.target, visible && Boolean(source))
  const workbenchRef = useRef<HTMLDivElement>(null)
  const retainUnplacedTab = viewOwnership === 'projection' && !projection && Boolean(retainedTabId)
  const bodyScope = JSON.stringify([workspaceId, topicId ?? null])
  const retainedBodyScope = JSON.stringify([topicId ?? null, retainedTabId ?? null, viewHostPrefix])
  const committedPlacement = useRef({ visible, retainUnplacedTab, projection, onTabSelect, scope: bodyScope, retainedBodyScope })
  useLayoutEffect(() => { committedPlacement.current = { visible, retainUnplacedTab, projection, onTabSelect, scope: bodyScope, retainedBodyScope } })
  function rejectUnconfirmedPlacement(): void {
    useAppStore.getState().reportError(new Error('This display location is no longer confirmed. Original content and input are kept; choose its current location.'), { kind: 'indeterminate' })
  }
  const projectionEntity = projection?.entity
  const projectionKey = projectionEntity ? `${projection?.presentationId}:${projectionEntity.kind}:${projectionEntity.kind === 'zone' ? projectionEntity.zoneId : projectionEntity.kind === 'tab' ? projectionEntity.tabId : projectionEntity.regionId}` : null
  const [projectionActiveGroupId, setProjectionActiveGroupId] = useState<string | null>(null)
  useEffect(() => setProjectionActiveGroupId(null), [projectionKey])
  const effectiveViewHostPrefix = projection ? `${projection.presentationId}-slot` : viewHostPrefix
  const storedLayout = useAppStore((state) => state.layouts[workspaceId])
  const retainedLayout = useRef(storedLayout)
  if (storedLayout) retainedLayout.current = storedLayout
  const ordinaryLayout = storedLayout ?? retainedLayout.current
  const residentLayout = ordinaryLayout
  const ordinaryObjectLayout = useWorkbenchObjectLayout(workspaceId, ordinaryLayout, viewOwnership !== 'projection' && !projection)
  const sourceWorkspace = source && isOriginalSourceWorkspaceProjection(workspaceId)
  const objectLayout = sourceWorkspace ? { layout: ordinaryLayout ?? null, choice: null, confirmed: true, issues: [] } : ordinaryObjectLayout
  const categoryWorkspace = useAppStore(state => viewOwnership === 'owner' && workspaceId === SCRATCH_WORKSPACE_ID && state.workbenchSpaceSelection?.workspaceId === workspaceId && state.workbenchSpaceSelection.zoneId === null && state.workbenchSpaceSelection.topicId === null ? state.config?.workspaces.find(workspace => workspace.id === workspaceId) : undefined)
  const projectedMemberIds = useMemo(() => projection ? workbenchProjectionTabIds(projection) : null, [projection?.entity, projection?.catalog])
  const tabs = useAppStore(useShallow((state) => projection && viewOwnership !== 'owner'
    ? Object.fromEntries([...projectedMemberIds ?? []].flatMap(id => state.tabs[id] ? [[id, state.tabs[id]!]] : []))
    : workbenchDisplayTabs(state.tabs, workspaceId, residentLayout)))
  // Page content keeps full Tab facts; only home references use the structural projection.
  const homeTabs = useAppStore(useShallow(state => workbenchDisplayTabs(workbenchNavigationTabs(state.tabs), workspaceId, residentLayout)))
  // Only resource owners decide content repeatability; projected chrome has no mode consumer.
  const presentedAgentIds = useMemo(() => viewOwnership === 'owner' && !source ? [...new Set(Object.values(tabs).flatMap(tab =>
    tab.workspaceId === workspaceId ? Object.values(tab.regions).flatMap(region => region.kind === 'agent' ? [region.sessionId] : []) : []))] : [], [tabs, viewOwnership, workspaceId])
  const activityPresentable = useWorkbenchActivityPresentation(presentedAgentIds)
  const ordinaryDisplayIds = useMemo(() => [...new Set(Object.values(tabs).flatMap(tab =>
    tab.workspaceId === workspaceId && viewTargets?.[tab.id] ? viewTargets[tab.id]!.flatMap(target => (target.surface === 'space' || target.surface === 'mote') && target.reference ? [target.reference.displayWorkspaceId] : []) : []))], [tabs, viewTargets, workspaceId])
  const ordinaryLayouts = useAppStore(useShallow(state => Object.fromEntries(ordinaryDisplayIds.map(id => [id, state.layouts[id]]))))
  // 切 Topic 就像切 Branch：换掉那一组 Tab。layout 仍只有一份，这里只是一次投影。
  // 当前 Topic 从活动 Tab 的绑定派生，而不是读一个只有面板点击会写的字段——否则从别的路径
  // 进入 Topic（点 Tab、会话恢复、Board 跳转）时它是空的，投影整个不发生。
  const retainedSpatialFocus = useAppStore(state => state.retainedSpatialFocus)
  const navigationInputPolicy = useAppStore(state => state.workbenchNavigationInputPolicy)
  const requestedInputRegionId = useAppStore(state => state.workbenchNavigationInputPolicy === 'target' ? state.workbenchSpaceSelection?.regionId : undefined)
  const mainSelection = useAppStore(state => state.workbenchSpaceSelection)
  // Source registration describes the context, not the selected Tab occurrence.
  // Every explicit presentation uses the same exact projection and slot owner.
  const zoneLayout = useMemo(() => projection ? projectWorkbenchProjection(projection.composition ?? residentLayout, tabs, projection, projectionActiveGroupId, viewOwnership) : null,
    [residentLayout, tabs, projection, projectionActiveGroupId, viewOwnership])
  const projectionContext = useMemo(() => projection && zoneLayout
    ? { ...projection, unsupportedTabIds: new Set([...zoneLayout.unsupportedTabIds, ...zoneLayout.layout?.groups.flatMap(group => {
        const tabId = group.activeTabId
        if (!tabId || !viewTargets?.[tabId]) return []
        const slotId = projection.entity.kind === 'region'
          ? workbenchRegionProjectionSlotId(effectiveViewHostPrefix, { displayWorkspaceId: workspaceId, groupId: group.id, tabId, regionId: projection.entity.regionId })
          : workbenchProjectionSlotId(effectiveViewHostPrefix, { displayWorkspaceId: workspaceId, groupId: group.id, tabId })
        return viewTargets[tabId]!.some(target => target.hostId === slotId) ? [] : [tabId]
      }) ?? []]),
      onSelect: (reference: Parameters<WorkbenchProjection['onSelect']>[0]) => {
        const current = committedPlacement.current
        if (!workbenchRef.current?.isConnected || !current.visible || current.retainUnplacedTab ||
          current.scope !== bodyScope || current.projection !== projection) { rejectUnconfirmedPlacement(); return }
        setProjectionActiveGroupId(reference.groupId); projection.onSelect(reference)
      } } : null, [projection, zoneLayout, viewTargets, effectiveViewHostPrefix, workspaceId, bodyScope])
  const layout = useMemo(
    () => {
      if (zoneLayout) return zoneLayout.layout
      if (sourceWorkspace) return ordinaryLayout ?? null
      if (viewOwnership === 'projection' && residentLayout) {
        const navigation = layoutForActiveTopic(residentLayout, tabs, topicId ?? null, false, retainedTabId)
        // Existing members remain navigable without inventing a selected occurrence.
        return retainedTabId ? navigation : { ...navigation, groups: navigation.groups.map(group => ({ ...group, activeTabId: null })) }
      }
      return objectLayout.layout ? layoutForLogicalRegionFocus(objectLayout.layout, tabs, retainedSpatialFocus?.displayWorkspaceId === workspaceId ? retainedSpatialFocus : null) : null
    },
    [zoneLayout, residentLayout, objectLayout.layout, viewOwnership, tabs, topicId, retainedTabId, retainedSpatialFocus, workspaceId, sourceWorkspace]
  )
  const lastConfirmedBody = useRef<{ scope: string; layout: WorkspaceLayout; displayWorkspaceId: string;
    renderContext: Omit<NonNullable<typeof projectionContext>, 'onSelect'>; viewHostPrefix: string } | null>(null)
  if (lastConfirmedBody.current?.scope !== retainedBodyScope) lastConfirmedBody.current = null
  if (viewOwnership === 'projection' && projection?.entity.kind === 'zone' && layout && projectionContext) {
    const { onSelect: _onSelect, ...renderContext } = projectionContext
    lastConfirmedBody.current = { scope: retainedBodyScope, layout, displayWorkspaceId: workspaceId, renderContext, viewHostPrefix: effectiveViewHostPrefix }
  }
  // This is retained presentation, never a confirmed action address. The old
  // body remains where it was while location-dependent actions use fresh facts.
  const bodyLayout = retainUnplacedTab ? lastConfirmedBody.current?.layout ?? null : layout
  const bodyContext = retainUnplacedTab && lastConfirmedBody.current
    ? { ...lastConfirmedBody.current.renderContext, placementConfirmed: false,
      onSelect: (reference: Parameters<WorkbenchProjection['onSelect']>[0]) => {
        const current = committedPlacement.current
        if (!workbenchRef.current?.isConnected || !current.visible || !current.retainUnplacedTab ||
          current.scope !== bodyScope || current.retainedBodyScope !== retainedBodyScope ||
          current.onTabSelect !== onTabSelect || !onTabSelect) { rejectUnconfirmedPlacement(); return }
        onTabSelect(reference.tabId, reference.groupId, reference.displayWorkspaceId)
      } } : projectionContext
  const bodyViewHostPrefix = retainUnplacedTab ? lastConfirmedBody.current?.viewHostPrefix ?? effectiveViewHostPrefix : effectiveViewHostPrefix
  const bodyDisplayWorkspaceId = retainUnplacedTab ? lastConfirmedBody.current?.displayWorkspaceId ?? workspaceId : workspaceId
  const showReferenceBody = retainUnplacedTab && !lastConfirmedBody.current
  const moveTab = useAppStore.getState().moveTab
  const openLauncher = useAppStore.getState().openLauncher
  const moveTabToNewGroup = useAppStore.getState().moveTabToNewGroup
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const [activeDrag, setActiveDrag] = useState<DragTabData | null>(null)
  const [splitTarget, setSplitTarget] = useState<SplitTarget | null>(null)
  const activeTab = activeDrag ? tabs[activeDrag.tabId] : null
  // A Workspace switch can happen while a drag is in flight (for example through a keyboard command).
  // The parked DndContext must not retain a DragOverlay or finish the gesture against a stale layout
  // when this Workbench becomes visible again.
  useEffect(() => {
    if (visible && !retainUnplacedTab) return
    setActiveDrag(null)
    setSplitTarget(null)
  }, [visible, retainUnplacedTab])

  const groupById = useMemo(
    () => new Map(layout?.groups.map((group) => [group.id, group]) ?? []),
    [layout?.groups]
  )

  // Owner lookup grows with this workspace's actual Tab memberships, never Tabs × groups.
  const ownerByTab = useMemo(() => {
    const owners = new Map<string, string>()
    for (const group of residentLayout?.groups ?? []) for (const id of group.tabOrder) owners.set(id, group.id)
    return owners
  }, [residentLayout?.groups])
  const homeReferences = useMemo(() => workbenchHomePresentationReferences(residentLayout, workspaceId, homeTabs), [residentLayout, workspaceId, homeTabs])
  const retainedOwners = useRef(new Map<string, string>())
  for (const [id, groupId] of ownerByTab) retainedOwners.current.set(id, groupId)
  for (const id of retainedOwners.current.keys()) if (!tabs[id]) retainedOwners.current.delete(id)

  useEffect(() => {
    const element = workbenchRef.current
    if (!element || !visible || !onTabSelect || projection || retainUnplacedTab) return
    let current = true
    // Retained View contents arrive through a portal owned by another Workbench.
    // Native events follow the visible DOM host, so both Tab clicks and a Region
    // focus inside that moved View identify the projection the person selected.
    const select = (event: Event): void => {
      if (!(event.target instanceof Element)) return
      const tabElement = event.target.closest<HTMLElement>('[data-workbench-tab-id]')
      // Tab buttons already invoke their React navigation owner with the Group.
      // A second tab-only native callback would erase that explicit choice.
      if (tabElement?.matches('button')) return
      const tabId = tabElement?.dataset.workbenchTabId
      // Header actions have their own navigation owner. They cannot choose a
      // View by borrowing the durable main workface's active Tab after a click.
      if (!tabId) return
      queueMicrotask(() => {
        if (!current || !element.isConnected) return
        const state = useAppStore.getState()
        const tab = state.tabs[tabId]
        if (tab && tab.workspaceId === workspaceId && (!topicId || tab.topicId === topicId)) onTabSelect(tab.id)
      })
    }
    element.addEventListener('click', select)
    element.addEventListener('focusin', select)
    return () => {
      current = false
      element.removeEventListener('click', select)
      element.removeEventListener('focusin', select)
    }
  }, [visible, onTabSelect, workspaceId, topicId, layout, projection, retainUnplacedTab])

  useEffect(() => {
    const element = workbenchRef.current
    if (!element || !visible || !projectionContext || projectionContext.displayWorkspaceId !== workspaceId) return
    let current = true
    // A retained View's native focus follows its physical public slot, even
    // when its React owner belongs to another Workbench.
    const select = (event: FocusEvent): void => {
      const input = event.target
      if (!(input instanceof Element) || input.closest('[hidden], [inert], [aria-hidden="true"]')) return
      const slot = input.closest<HTMLElement>('[data-workbench-tab-id]')
      if (!slot || slot.matches('button') || !element.contains(slot)) return
      const tabId = slot.dataset.workbenchTabId, groupId = slot.dataset.workbenchGroupId
      if (!tabId || !groupId || projectionContext.unsupportedTabIds.has(tabId)) return
      const held = projectionContext.selection.filter(reference => reference.displayWorkspaceId === workspaceId &&
        reference.groupId === groupId && reference.tabId === tabId)
      const region = input.closest<HTMLElement>('[data-workbench-region-id]')
      const regionId = region && slot.contains(region) ? region.dataset.workbenchRegionId : held.length === 1 ? held[0]!.regionId : undefined
      if (!regionId) return
      const reference = { displayWorkspaceId: workspaceId, groupId, tabId, regionId }
      const slotId = projectionContext.entity.kind === 'region'
        ? workbenchRegionProjectionSlotId(effectiveViewHostPrefix, reference)
        : workbenchProjectionSlotId(effectiveViewHostPrefix, reference)
      if (slot.id !== slotId || !projectionContext.catalog.locations.some(location =>
        workbenchProjectionMatches(projectionContext, location) && sameWorkbenchProjectionSelection(location, reference))) return
      queueMicrotask(() => {
        if (!current || !element.isConnected || !element.contains(input) || document.activeElement !== input ||
          input.closest('[data-workbench-tab-id]') !== slot || slot.id !== slotId ||
          slot.dataset.workbenchTabId !== tabId || slot.dataset.workbenchGroupId !== groupId ||
          input.closest('[hidden], [inert], [aria-hidden="true"]')) return
        const state = useAppStore.getState(), tab = state.tabs[tabId], liveLayout = state.layouts[workspaceId]
        const group = liveLayout?.groups.find(candidate => candidate.id === groupId)
        const member = projectionContext.catalog.tabs.find(candidate => candidate.tabId === tabId)
        if (!tab || member?.workspaceId !== tab.workspaceId || !tab.regions[regionId] || !regionIds(tab.layout.root).includes(regionId) ||
          !liveLayout || !groupIds(liveLayout.root).includes(groupId) || !group?.tabOrder.includes(tabId)) return
        projectionContext.onSelect(reference)
      })
    }
    element.addEventListener('focusin', select)
    return () => { current = false; element.removeEventListener('focusin', select) }
  }, [visible, projectionContext, effectiveViewHostPrefix, workspaceId])

  function onDragStart(event: DragStartEvent): void {
    const data = event.active.data.current as DragTabData | undefined
    if (data?.kind === 'tab') setActiveDrag(data)
  }

  function onDragMove(event: DragMoveEvent): void {
    const point = dragPoint(event)
    const target = point ? splitTargetAtPoint(point) : null
    setSplitTarget(target && workbenchDisplayGroupMatches(useAppStore.getState().layouts[workspaceId], target.groupId) ? target : null)
  }

  function onDragEnd(event: DragEndEvent): void {
    const drag = activeDrag
    const target = splitTarget
    setActiveDrag(null)
    setSplitTarget(null)
    if (!drag || !target && !event.over) return
    const current = committedPlacement.current
    const original = useAppStore.getState().layouts[workspaceId]
    const targetGroupId = target?.groupId ?? (event.over?.data.current as DropData | undefined)?.groupId
    if (!workbenchRef.current?.isConnected || !current.visible || current.scope !== bodyScope || current.projection !== projection ||
      !workbenchDisplayReferenceMatches(original, { groupId: drag.groupId, tabId: drag.tabId }) ||
      !targetGroupId || !workbenchDisplayGroupMatches(original, targetGroupId)) { rejectUnconfirmedPlacement(); return }
    if (target) {
      moveTabToNewGroup(workspaceId, drag.tabId, drag.groupId, target.groupId, target.direction)
      return
    }
    const over = event.over?.data.current as DropData | undefined
    if (!over) return
    const targetGroup = groupById.get(targetGroupId)
    if (!targetGroup) return
    // 这个下标是在**用户看到的**（已按 Topic 投影的）tabOrder 上算的。store 的 moveTab 负责把它
    // 翻译回未投影的存储坐标——两套坐标只要落点前有一张别的 Topic 的 Tab 就分家（#556）。
    const visibleTargetIndex =
      over.kind === 'tab'
        ? Math.max(0, targetGroup.tabOrder.indexOf(over.tabId))
        : targetGroup.tabOrder.length
    moveTab(workspaceId, drag.tabId, drag.groupId, targetGroupId, visibleTargetIndex)
  }

  function newTab(groupId: string): void {
    if (sourceWorkspace) {
      useAppStore.getState().openOriginalSpaceLauncher(workspaceId, groupId)
      return
    }
    const current = committedPlacement.current
    if ((projection || viewOwnership === 'projection') && (!workbenchRef.current?.isConnected || !current.visible || current.retainUnplacedTab ||
      current.scope !== bodyScope || current.projection !== projection)) { rejectUnconfirmedPlacement(); return }
    if (viewOwnership === 'projection' && !projection) {
      const currentLayout = useAppStore.getState().layouts[workspaceId]
      if (!currentLayout || !groupIds(currentLayout.root).includes(groupId) || !currentLayout.groups.some(group => group.id === groupId)) {
        rejectUnconfirmedPlacement(); return
      }
    }
    if (onCreateTab) { onCreateTab(groupId); return }
    if (projection) {
      const zone = workbenchProjectionZone(projection)
      const state = useAppStore.getState()
      if (!zone) {
        state.reportError(new Error('The exact Zone resource Group is unavailable here. Existing content is kept; create its Tab from the original resource workface.'))
        return
      }
      const presentationOnly = groupId === workbenchZoneUnplacedGroupId(zone.zoneId)
      const reveal = viewOwnership === 'owner'
      const tabId = openLauncher({ workspaceId: zone.workspaceId, displayWorkspaceId: projection.displayWorkspaceId,
        ...(!presentationOnly && groupId ? { tabGroupId: groupId } : {}), zoneId: zone.zoneId, reveal })
      if (reveal) return
      const created = useAppStore.getState()
      const tab = tabId ? created.tabs[tabId] : undefined
      const originalGroup = presentationOnly ? created.layouts[projection.displayWorkspaceId]?.groups.find(group => group.tabOrder.includes(tabId!))?.id : groupId
      if (tab && originalGroup) projection.onSelect({ displayWorkspaceId: workspaceId, groupId: originalGroup, tabId: tab.id, regionId: tab.layout.activeRegionId })
      return
    }
    const choice = objectLayout.choice
    const zone = choice?.zoneId ? workbenchSelectionCatalog(useAppStore.getState()).zones.find(item => item.zoneId === choice.zoneId) : undefined
    if (choice?.zoneId && !zone) { rejectUnconfirmedPlacement(); return }
    const resourceWorkspaceId = zone?.workspaceId ?? workspaceId
    const tabId = openLauncher({ workspaceId: resourceWorkspaceId, displayWorkspaceId: workspaceId, ...(groupId ? { tabGroupId: groupId } : {}),
      ...(choice?.zoneId ? { zoneId: choice.zoneId } : topicId ? { topicId } : {}), reveal: viewOwnership === 'owner' })
    if (tabId) onTabSelect?.(tabId, groupId)
  }

  if (categoryWorkspace) return <div ref={workbenchRef} className="workspace-workbench topic-category-overview">
    {leadingChrome ? <header className="pane-tabbar pane-tabbar--root">{leadingChrome}</header> : null}
    <SurfaceState title="Select a Topic" description="Choose a Topic from the directory to open its discussions." />
  </div>
  if (source && !residentLayout) {
    return <div ref={workbenchRef} className="workspace-workbench workspace-workbench--merged" hidden={!visible}
      data-original-source-space={source.key} data-source-runtime={source.target.reference.runtimeId}>
      <header className="pane-tabbar pane-tabbar--root">{leadingChrome}</header>
      <div className="pane-body"><SurfaceState role="status" title="Original Space observation unavailable"
        description={sourceObservation?.error ?? source.issue ?? 'The original Source is unavailable. Its owning project and private input are retained; refresh its Source to retry.'}
        details={{ summary: 'Original Source', content: <code>{source.target.reference.runtimeId}</code> }} />
      </div>
    </div>
  }
  const hasContextTabs = Object.values(tabs).some(tab => tab.workspaceId === workspaceId && (!topicId || tab.topicId === topicId))
  const membersConfirmed = Boolean(residentLayout && residentLayout.groups.every(group => group.tabOrder.every(id => Boolean(tabs[id]))))
  if (viewOwnership === 'projection' && !retainedTabId && !projection && !hasContextTabs) {
    const confirmedEmpty = membersConfirmed && layout && (topicId ? moteContext && !moteContext.issue : true)
    return <div ref={workbenchRef} className="workspace-workbench" data-workbench-pending-owner>
      {presentationAction ? <header className="pane-tabbar pane-tabbar--root"><div className="pane-tabbar__actions">{presentationAction}</div></header> : null}
      {confirmedEmpty ? <EmptyWorkbench visible={visible} tabGroupId={layout.activeGroupId} onCreate={() => newTab(layout.activeGroupId)} />
        : <SurfaceState role="status" title="Original context retained" description="Workspace members are still restoring" />}
    </div>
  }
  const showUnselectedBody = viewOwnership === 'projection' && !projection && !retainedTabId && hasContextTabs
  const projectedTab = retainedTabId ? tabs[retainedTabId] : undefined
  const original = projectedTab?.workspaceId === workspaceId && (!topicId || projectedTab.topicId === topicId) ? projectedTab : undefined
  const projectedZoneId = projection?.entity.kind === 'zone' ? projection.entity.zoneId : null
  const emptyZone = source ? !hasContextTabs && membersConfirmed : projectedZoneId
    ? Boolean(zoneLayout?.layout && !zoneLayout.issues.length && projection!.selection.length === 0 &&
      !projection!.catalog.tabs.some(tab => tab.zoneId === projectedZoneId))
    : Boolean(!source && !hasContextTabs && membersConfirmed && !moteContext?.issue && storedLayout && objectLayout.confirmed && objectLayout.choice?.zoneId && objectLayout.choice.tabId === null &&
      objectLayout.layout?.groups.every(group => group.tabOrder.length === 0))
  const scopeIssues = source ? (sourceObservation?.error ?? source.issue) ? [sourceObservation?.error ?? source.issue!] : [] : viewOwnership === 'owner' && !projection ? objectLayout.issues : zoneLayout?.issues ?? []
  const projectionIssue: RenderableServiceNotice | null = scopeIssues.length ?
    { kind: 'indeterminate', notice: { step: 'Original work surface retained', mode: scopeIssues.join(' '),
      restore: 'Select a Tab in its Group, or reopen the original work surface in Space.' } }
    : !source && !storedLayout && residentLayout && !projection ? { kind: 'indeterminate', notice: {
      step: 'Original work surface retained', mode: 'Display layout is still restoring. Existing content and drafts are kept.',
      restore: 'Reopen the original work surface in Space to continue recovery.' } } : null
  const projectionNotice = projectionIssue ? <ServiceWindowNotice notice={projectionIssue} /> : null
  const projectionState = projectionIssue ? <ServiceWindowNotice notice={projectionIssue} layout="surface" /> : null
  const retainedNotice = retainedTabId && !showReferenceBody ? <RetainedWorkbenchNotice key={retainedBodyScope}
    workspaceId={workspaceId} targetTabId={retainedTabId} available={Boolean(original)} visible={visible}
    active={retainUnplacedTab} issues={scopeIssues} /> : null
  const contentNotice = retainedNotice || projectionIssue ? (layout: 'inline' | 'surface') => <>
    {!retainedNotice || !retainUnplacedTab ? <ServiceWindowNotice notice={projectionIssue} layout={layout} /> : null}
    {retainedNotice}
  </> : undefined
  if (!layout && viewOwnership !== 'owner' && !retainUnplacedTab && !showUnselectedBody) return projection ? <div className="workspace-workbench" data-workbench-pending-owner><div className="pane-body">{projectionState}</div></div> : null
  if (layout && viewOwnership === 'projection' && (projection?.entity.kind === 'region' || projection?.entity.kind === 'tab')) {
    const entity = projection.entity
    const reference = projection.selection.length === 1 ? projection.selection[0] : undefined
    const tab = reference && tabs[reference.tabId]
    const confirmed = reference && tab && reference.displayWorkspaceId === workspaceId &&
      (entity.kind === 'region' ? reference.regionId === entity.regionId && tab.regions[entity.regionId] : reference.tabId === entity.tabId) &&
      layout.groups.some(group => group.id === reference.groupId && group.activeTabId === reference.tabId) &&
      !projectionContext?.unsupportedTabIds.has(reference.tabId)
    const slotId = confirmed ? entity.kind === 'region'
      ? workbenchRegionProjectionSlotId(effectiveViewHostPrefix, reference)
      : workbenchProjectionSlotId(effectiveViewHostPrefix, reference) : undefined
    return <WorkbenchProjectionContext.Provider value={projectionContext}>
      <div ref={workbenchRef} className="workspace-workbench">
        {projectionHeader}
        <div className="pane-body">{confirmed ? projectionNotice : projectionState}
          <WorkbenchSlot id={slotId} generation={slotId} data-workbench-tab-id={reference?.tabId} data-workbench-group-id={reference?.groupId}
            className={entity.kind === 'region' ? 'workbench-region-slot' : 'workbench-tab-slot'}
            unavailable={projectionNotice ? null : entity.kind === 'region'
              ? <SurfaceState role="status" title="Original Region retained" description="This Region is not confirmed here yet. Its content and reference are kept; choose its original location." />
              : <SurfaceState role="status" title="Original Tab retained" description="The exact Tab occurrence is not confirmed here. Its content and reference are kept; choose its original location." />} />
        </div>
      </div>
    </WorkbenchProjectionContext.Provider>
  }
  // 单 Pane 与分屏都让 Tabbar 从窗口顶边开始；分屏只把一次必要的全局 chrome 传给首个 Pane。
  const rootIsLeaf = bodyLayout?.root.type === 'leaf'
  const workbench = (
    <WorkbenchProjectionContext.Provider value={projectionContext}>
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={onDragStart}
      onDragMove={onDragMove}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        setActiveDrag(null)
        setSplitTarget(null)
      }}
      autoScroll={false}
    >
      <div ref={workbenchRef} className={`workspace-workbench ${rootIsLeaf ? 'workspace-workbench--merged' : ''}`} hidden={source ? !visible : undefined}
        data-workbench-retained-reference={retainUnplacedTab ? retainedTabId : undefined}
        data-original-source-space={source?.key} data-source-runtime={source?.target.reference.runtimeId}>
        {(retainedTabId && showReferenceBody || showUnselectedBody) ? <div className="workbench-reference-body">
          <RetainedWorkbenchTab workspaceId={workspaceId} tabs={tabs} layout={layout ?? undefined}
            original={original} targetTabId={retainedTabId} viewHostPrefix={viewHostPrefix} visible={visible} presentationAction={presentationAction} onRecoverTab={onRecoverTab ?? (id => onTabSelect ? onTabSelect(id) : useAppStore.getState().reportError(new Error('This Tab is retained. Reopen its original location in Space to continue.')))} topicId={topicId} onNewTab={showUnselectedBody ? newTab : undefined} />
        </div> : null}
        <div className="workbench-layout-body" data-workbench-layout-state={showUnselectedBody || retainUnplacedTab && !bodyLayout ? 'parked' : undefined}
          aria-hidden={showUnselectedBody || retainUnplacedTab && !bodyLayout ? true : undefined} inert={showUnselectedBody || retainUnplacedTab && !bodyLayout}>
        <WorkbenchProjectionContext.Provider value={bodyContext}>
        <WorkbenchSlotScope generation={!showUnselectedBody && bodyLayout ? 'layout' : 'empty'}>
        {!showUnselectedBody && bodyLayout ? <SplitNode
          node={bodyLayout.root}
          nodePath=""
          workspaceId={bodyDisplayWorkspaceId}
          layout={bodyLayout}
          allLayout={viewOwnership === 'owner' ? storedLayout ?? bodyLayout : bodyLayout}
          splitTarget={splitTarget}
          surfaceVisible={visible}
          nativeSurfacesVisible={visible && activeDrag === null}
          interactiveResize={interactiveResize}
          isRootLeaf={rootIsLeaf}
          showWindowChrome={viewOwnership === 'owner'}
          leadingChrome={leadingChrome}
          presentationAction={presentationAction}
          viewHostPrefix={bodyViewHostPrefix}
          onNewTab={newTab}
          emptyZone={emptyZone}
          recoveryNotice={contentNotice}
        /> : <><header className="pane-tabbar pane-tabbar--root">{leadingChrome}</header>
          <div className="pane-body">{retainedNotice ?? projectionState ?? <SurfaceState title="Original Tab retained" description="Workspace layout is still restoring" role="status" />}</div></>}
        </WorkbenchSlotScope>
        </WorkbenchProjectionContext.Provider>
        </div>
      </div>
      {viewOwnership === 'owner' && Object.values(tabs).filter(tab => tab.workspaceId === workspaceId).map(tab => {
        const targets = viewTargets?.[tab.id] ?? EMPTY_VIEW_TARGETS
        const regions = Object.values(tab.regions)
        const repeatableContent = regions.length > 0 && regions.every(region => region.kind === 'browser' || region.kind === 'agent' && activityPresentable[region.sessionId])
        const activityOnly = regions.length > 0 && regions.every(region => region.kind === 'agent' && activityPresentable[region.sessionId])
        const visibleExternal = activityOnly ? targets.filter(target => target.visible !== false && target.surface !== 'space') : []
        const confirmedReferenceGroup = (target: WorkbenchViewTarget | undefined) => {
          const ref = target?.reference
          return target && ref?.tabId === tab.id &&
            (Object.hasOwn(tab.regions, ref.regionId) || target.projection?.selectionMode === 'parent-occurrence') &&
            (target.surface === 'space' || target.surface === 'mote' ? workbenchDisplayReferenceMatches(ordinaryLayouts[ref.displayWorkspaceId], ref)
              : target.projection?.catalog.locations.some(location => sameWorkbenchProjectionSelection(location, ref)))
            ? ref.groupId : undefined
        }
        const homeReference = homeReferences.get(tab.id)
        const homeId = homeReference ? workbenchProjectionSlotId(viewHostPrefix, homeReference) : `${viewHostPrefix}:${tab.id}`
        const secondaryInputTarget = navigationInputPolicy === 'preserve' || navigationInputPolicy === 'target' && requestedInputRegionId
          ? focusedSecondaryWorkbenchTarget(tab, targets, homeId, homeReference, requestedInputRegionId ?? undefined) : undefined
        const inputTarget = navigationInputPolicy === 'preserve' ? focusedPrimaryWorkbenchTarget(tab, targets) : undefined
        // A unique visible activity presentation keeps its input tree through
        // preview and pin. Activation still belongs to the actual target.
        const mainTarget = targets.find(target => target.surface === 'space' && target.visible !== false &&
          target.reference?.displayWorkspaceId === mainSelection?.workspaceId && target.reference?.groupId === mainSelection?.groupId &&
          target.reference?.tabId === mainSelection?.tabId && target.reference?.regionId === mainSelection?.regionId)
        const proposedProjection = confirmedReferenceGroup(secondaryInputTarget) ? undefined : (confirmedReferenceGroup(inputTarget) ? inputTarget : undefined) ??
          (navigationInputPolicy !== 'target' ? [...targets].reverse().find(target => target.visible !== false && target.surface !== 'space' && !target.reference) : undefined) ??
          mainTarget ??
          (repeatableContent ? committedPrimaryWorkbenchTarget(tab, targets.filter(target => target.surface === 'focus')) : undefined) ??
          (visibleExternal.length === 1 ? visibleExternal[0] : undefined) ??
          (repeatableContent ? targets.find(target => target.surface === 'space') : undefined) ??
          [...targets].reverse().find(target => target.visible !== false && target.surface !== 'space') ?? targets.find(target => target.visible !== false) ??
          [...targets].reverse().find(target => target.surface !== 'space') ?? targets[0]
        // A target input request for another Tab does not replace this Tab's
        // committed secondary input tree with its original primary body.
        const targetsThisTab = navigationInputPolicy === 'target' && requestedInputRegionId && Object.hasOwn(tab.regions, requestedInputRegionId)
        const projection = repeatableContent && !targetsThisTab && confirmedReferenceGroup(proposedProjection) &&
          committedSecondaryWorkbenchTarget(tab, proposedProjection, homeId, homeReference) ? undefined : proposedProjection
        const confirmedDisplayGroup = confirmedReferenceGroup(projection)
        if (confirmedDisplayGroup) retainedOwners.current.set(tab.id, confirmedDisplayGroup)
        const originalOwnerId = ownerByTab.get(tab.id) ?? retainedOwners.current.get(tab.id)
        const ownerId = projection?.surface === 'space' && confirmedDisplayGroup ? confirmedDisplayGroup : originalOwnerId ?? confirmedDisplayGroup
        const projectedGroup = ownerId ? groupById.get(ownerId) : undefined
        const regionTarget = projection?.projection?.entity.kind === 'region' ? projection : undefined
        const projectedSurface = regionTarget?.reference ? tab.regions[regionTarget.reference.regionId] : undefined
        // The original Region portal already supplies its complete content at
        // this exact destination, including a Browser's native stage. A second
        // thin Browser destination at that same host would split its geometry.
        const nativeRegionTarget = projectedSurface
          ? confirmedRegionTarget(regionTarget, tab.id, projectedSurface.regionId) : undefined
        const tabProjection = regionTarget ? undefined : projection
        const targetId = tabProjection?.hostId ?? null
        const primaryReference = targetId === null ? homeReferences.get(tab.id) : tabProjection?.reference
        const retainedHere = primaryReference && retainedSpatialFocus?.tabId === tab.id &&
          primaryReference.displayWorkspaceId === retainedSpatialFocus.displayWorkspaceId && primaryReference.groupId === retainedSpatialFocus.groupId
        const windowTarget = windowTargets.find(({ target }) => target?.kind === 'tab' && target.tabId === tab.id)?.target ?? undefined
        const detached = workbenchWindowPlacement(windowTarget ?? (primaryReference
          ? { kind: 'tab', displayWorkspaceId: primaryReference.displayWorkspaceId, groupId: primaryReference.groupId, tabId: tab.id } : null))
        const tabVisible = Boolean(detached) || (targetId !== null && (tabProjection?.surface ? tabProjection.visible === true : true)) || (targetId === null && visible && projectedGroup?.activeTabId === tab.id)
        return <WorkbenchContentHost key={tab.id} workspaceId={workspaceId} tab={tab} targets={targets}
          homeId={homeId} targetId={targetId} tabProjection={tabProjection} regionTarget={nativeRegionTarget}
          tabDetached={Boolean(detached)} reference={primaryReference ?? undefined}
          retainedRegionId={retainedHere && (targetId === null || tabProjection?.surface === 'space')
            ? retainedSpatialFocus.regionId : tabProjection?.retainedRegionId ?? null}
          groupId={confirmedDisplayGroup ?? homeReference?.groupId} tabVisible={tabVisible}
          nativeSurfacesVisible={tabVisible && activeDrag === null} interactiveResize={interactiveResize}
          showBorrowedNotice={Boolean(tabProjection && tabProjection.surface !== 'space' && visible && projectedGroup?.activeTabId === tab.id)}
          missingPlacement={Boolean(originalOwnerId && !confirmedDisplayGroup && !homeReference && !tabProjection)}
          onBrowserControlConfirmation={onBrowserControlConfirmation} />
      })}
      <DragOverlay dropAnimation={null}>
        {activeTab ? <DragPreview tab={activeTab} /> : null}
      </DragOverlay>
    </DndContext>
    </WorkbenchProjectionContext.Provider>
  )
  return <WorkbenchWindowTargetsContext.Provider value={windowTargets}><SpaceSourceReaders>{workbench}</SpaceSourceReaders></WorkbenchWindowTargetsContext.Provider>
}

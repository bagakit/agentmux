import { useTerminalKeyframe } from '../lib/use-timeline-keyframe'
import { applyTerminalCheckpoint, terminalGridMatches } from '@agentmux/terminal-semantics'
import type { TerminalRegionReadingRecord } from '../../../shared/workbench-user-state'
import type { TerminalSessionSnapshot } from '../../../shared/contracts'
import { observeThemePalette } from '@agentmux/client-ui/theme'
import { TextInput } from '@agentmux/client-ui/input'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { rendererPerformance } from '../lib/renderer-performance'
import { clientIncidentDispatcher, createClientIncidentRecorder } from '../lib/client-incident-recorder'
import { createTerminalInteractionObservation } from '../lib/terminal-interaction-observation'
import { observeTerminalAttachment } from '../lib/terminal-attachment-observation'
import type { TerminalSessionSource } from '../lib/terminal-session-source'
import { tabSwitchIdentity, tabSwitchIdentityChanged, tabSwitchObservation, type TabSwitchReader } from '../lib/tab-switch-observation'
import { useWorkbenchBrowserPresentation, type WorkbenchPresentation } from '../lib/workbench-presentation'
import { subscribeTerminalInput } from '@agentmux/client-ui/terminal/input'
import { activateTerminalImages } from '@agentmux/client-ui/terminal/images'
import type { AgentMuxTerminalViewObservation, RendererTerminalCleanupContext, RendererTerminalWriteContext } from '@agentmux/core/control'
import type { AgentMuxRunAttachment, AgentMuxTerminalReplyProfile, AgentMuxTerminalResize } from '@agentmux/core'
import { observeRead } from '@agentmux/core/observation-read'
import { terminalCheckpointHistoryPolicy, terminalContinuationSteps } from '@agentmux/core/terminal-continuation'
import { registerTerminalReadingCheckpoint, registerTerminalViewObservation, type TerminalInputGeometry } from '../lib/terminal-view-observation'
import { attachTerminalReading, captureTerminalReading, followTerminalReadingCut, loadTerminalRegionReading, readTerminalRegionPreference, rememberTerminalRegionReading, takeTerminalRegionReading, terminalRegionReadPosition, trackTerminalReadingSelection, type TerminalReadingPlacement } from '../lib/terminal-region-reading'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import type { WebglAddon } from '@xterm/addon-webgl'
import { Terminal, type IBuffer, type IBufferCellPosition, type IMarker } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { SemanticIcon, semanticIconComponent, type SemanticIconId } from '@agentmux/client-ui/icons'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RuntimeEvent, SessionControl, SessionSnapshot, TerminalThemeId } from '../../../shared/contracts'
import { TERMINAL_FONT_SIZE_DEFAULT } from '../../../shared/contracts'
import { api } from '../lib/api'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { findWorkbenchRegion, workspaceRootForPath } from '../lib/workbench-tabs'
import { dismissOpenDestinationRequest, type OpenHttpLinkOrigin } from '../lib/open-destination'
import { parseAmuxObjectLink } from '@agentmux/core/sharing'
import { useAppStore, currentCoreSpatialGraph } from '../store'
import { observeTerminalAssociation, terminalConnectionWarnings, useObservedAppStore } from '../lib/use-observed-app-store'
import { useShallow } from 'zustand/react/shallow'
import { shallow } from 'zustand/shallow'
import { installTerminalOscHandlers } from '../lib/terminal-capability-replies'
import {
  isTerminalLinkClick,
  terminalLinkModifierOpensSystemBrowser
} from '../lib/terminal-link-gesture'
import {
  isSystemArtifactPath,
  type TerminalPathLink
} from '@agentmux/client-ui/terminal-path-link'
import { terminalLinksAtRow } from '../lib/terminal-link-range'
import { terminalContextPathAtBufferCell } from '../lib/terminal-context-path'
import { terminalLinkReadoutOverlapsText } from '../lib/terminal-link-readout'
import { openTerminalFileLink, terminalFileMenuActions, type TerminalFileMenuAction } from '../lib/terminal-file-action'
import { createSessionProjectFileContextSelector, sessionFileResourcePath, type SessionProjectFileContext } from '../lib/session-project-file-context'
import { openSessionFileLink } from '../lib/session-link-opening'
import { sameWorkbenchProjectionSelection } from '../lib/workbench-projection'
import { resolveFocusLinkDestination } from '../../../shared/focus-preferences'
import { createTerminalPasteInput, installTerminalPasteSanitizer, pasteIntoTerminal, type TerminalPasteTarget } from '../lib/terminal-paste'
import {
  terminalOutputCopyLabels,
  terminalScrollbackText,
  terminalViewportText,
  type TerminalOutputCopyScope
} from '../lib/terminal-buffer-copy'
import { resolveTerminalDeclaredLink, resolveTerminalLinkPath, terminalLocalWorkspaceIndex,
  type TerminalLinkScope, type TerminalLinkTarget } from '../lib/terminal-link-target'
import { directoryIdentity, workspaceZoneId } from '../../../shared/space-addresses'
import { terminalOptions, terminalTheme, activateTerminalUnicodeWidth, UNICODE_WIDTH_VERSION } from '../lib/terminal-theme'
import { terminalKeyEventHandler } from '../lib/terminal-shortcuts'
import { matchShortcut } from '../lib/shortcut-registry'
import {
  DEFAULT_TERMINAL_SEARCH_TOGGLES,
  searchTerminalFromSurface,
  toggleTerminalSearch,
  type TerminalSearchOwner,
  type TerminalSearchToggles
} from '../lib/terminal-search'
import {
  TERMINAL_SEARCH_HIGHLIGHT_LIMIT,
  subscribeTerminalSearchCount
} from '../lib/terminal-search-count'
import { boundedTerminalHistoryRead, terminalHistoryPage, type TerminalHistoryRead, finishTerminalReplayRecovery, terminalContinuationOutcome, terminalReplayGeometryOutcome, terminalViewportSyncOutcome, type TerminalContinuationAbsence } from '../lib/terminal-replay'
import { TERMINAL_REPLAY_BATCH_BYTES, TERMINAL_REPLAY_RESIZES_PER_TASK, batchTerminalReplay, hydrateTerminalReplay, recoverTerminalRetainedOutput, restoreTerminalCheckpoint, terminalHistoryBoundary, yieldTerminalWork as yieldTerminalTask, type TerminalReplayChunk } from '@agentmux/client-ui/terminal/replay'
import { acquireTerminalResourceOwners } from '../lib/terminal-resource-owners'
import { TerminalViewportSynchronizer } from '../lib/terminal-viewport-sync'
import {
  observeTerminalReadingChoice,
  observeTerminalReadingIntent,
  rememberTerminalViewport,
  restoreTerminalViewport,
  type TerminalViewportMemory
} from '../lib/terminal-viewport-memory'
import { composeTerminalLiveOutputWrite, terminalLiveOutputChunk } from '@agentmux/client-ui/terminal/live-output'
import { TerminalLiveDelivery, type TerminalLiveChange } from '../lib/terminal-live-delivery'
import { planTerminalRepair, terminalRepairCut } from '../lib/terminal-repair'
import { terminalStartupPhase } from '../lib/terminal-startup'
import { isVanishedAgentRunError } from '../lib/terminal-attach-recovery'
import { backgroundTerminalOpening } from '../lib/terminal-opening'
import { TerminalInitialObservationRecovery } from '../lib/terminal-initial-observation-recovery'
import {
  TERMINAL_REVEAL_DEADLINE_MS,
  terminalAcceptsInput,
  terminalInputSender,
  terminalRevealDecision,
  terminalRevealServiceOutcome
} from '../lib/terminal-reveal'
import { agentSessionServiceOutcome, nativeSessionServiceOutcome, nativeSessionServiceCause, hookIngressServiceOutcome, hookDeliveryServiceOutcome, classifyServiceNotice, serviceNoticeToRender } from '../lib/service-window-notice'
import { runServiceProjection, useRunService } from '../lib/run-service-projection'
import { terminalConnectionNotices } from '../lib/runtime-endpoint-notice'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { TerminalServiceNotices } from './TerminalServiceNotices'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import {
  OpenDestinationPopover,
  type OpenDestinationRequest
} from './OpenDestinationBar'
import { TerminalContextMenu } from './TerminalContextMenu'
import { TerminalReplayGapNotice, TERMINAL_GAP_NOTICE } from './TerminalReplayGapNotice'
import { errorIdentity } from '@agentmux/client-ui/error-presentation'
import { terminalIdentityMenuActions } from '../lib/terminal-identity-menu'
import { FullPageLoadingSurface } from './FullPageLoadingSurface'
import { SessionRecap } from './SessionRecap'
import type { MouseTrackingMode } from '../lib/terminal-selection-mode'
import { regionCaretFocusTargets } from '../lib/region-focus'
import { isMacPlatform } from '../lib/host-platform'

const ThemeActionSearchIcon = semanticIconComponent('action.search')
const ThemeNavigationUpIcon = semanticIconComponent('navigation.up')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeActionCloseIcon = semanticIconComponent('action.close')

let webglModule: typeof WebglAddon | Promise<typeof WebglAddon | null> | null | undefined

function importWebglAddon() {
  return import('@xterm/addon-webgl').then(
    ({ WebglAddon }) => webglModule = WebglAddon,
    error => {
      console.warn('[terminal] WebGL module unavailable; xterm DOM renderer remains active', error)
      return webglModule = null
    }
  )
}

function applyTerminalViewport(terminal: Terminal, memory: TerminalViewportMemory): void {
  const buffer = terminal.buffer.active
  const target = restoreTerminalViewport(memory, buffer.baseY)
  // After resize the DOM can still have the old scroll range. Set the buffer row first.
  if (target.kind === 'latest') terminal.scrollToLine(buffer.baseY)
  else terminal.scrollToLine(target.line)
}

function terminalSelectionText(terminal: Terminal | null): string {
  return terminal?.hasSelection() ? terminal.getSelection() : ''
}

function reportError(error: unknown): void {
  useAppStore.getState().reportError(error)
}

const MAX_PENDING_OUTPUT_EVENTS = 256
const MAX_PENDING_OUTPUT_BYTES = 512 * 1024

/**
 * 搜索的三个开关。字形沿用终端搜索的通用惯例（Aa 大小写、.* 正则、ab| 全词），
 * 让认得其他编辑器的人不用学。`label` 同时作 title 与 aria-label——鼠标和读屏看到同一句话。
 */
const SEARCH_TOGGLES: ReadonlyArray<{
  key: keyof TerminalSearchToggles
  label: string
  icon: SemanticIconId
}> = Object.freeze([
  { key: 'caseSensitive', label: 'Match case', icon: 'editor.match-case' },
  { key: 'regex', label: 'Use regular expression', icon: 'editor.match-regexp' },
  { key: 'wholeWord', label: 'Match whole word', icon: 'editor.match-word' }
])

type TerminalLinkRequest = OpenDestinationRequest & { terminalGeneration: number; origin: OpenHttpLinkOrigin; presentation: Pick<WorkbenchPresentation, 'surface' | 'onSelectRegion'> }
type TerminalLinkPreviewContent =
  | { kind: 'http'; url: string }
  | { kind: 'object'; url: string }
  | { kind: 'file'; label: string; system: 'local' | 'unavailable' | false }
type TerminalLinkPreview = TerminalLinkPreviewContent & { placement: 'top' | 'bottom' }

function terminalPathAtPointer(
  terminal: Terminal | null,
  element: HTMLElement,
  clientX: number,
  clientY: number,
  scope: TerminalLinkScope
): TerminalPathLink | null {
  if (!terminal || terminal.cols <= 0 || terminal.rows <= 0) return null
  const screen = element.querySelector('.xterm-screen')
  if (!screen) return null
  const rect = screen.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const column = Math.floor(((clientX - rect.left) / rect.width) * terminal.cols) + 1
  const row = Math.floor(((clientY - rect.top) / rect.height) * terminal.rows)
  if (row < 0 || row >= terminal.rows || column < 1 || column > terminal.cols) return null
  const lineNumber = terminal.buffer.active.viewportY + row
  return terminalContextPathAtBufferCell(terminal, column, lineNumber + 1, scope.workspaceRoot, scope.homeDir, scope.registeredWorkspaces)
}

function terminalFileLabel(file: TerminalPathLink): string {
  return file.workspace ? file.workspace.path.replace(/\/+$/, '') + '/' + file.path : file.path
}

// 终端与对话正文都要判「哪些 scheme 点了能打开」，那必须是同一个判据，而不是各抄一份。判据本体
// 住在 lib/open-destination.ts——对话渲染器不能在模块加载期拖进 xterm，所以共用出口只能放在那边。
// 这里不再包一层同义的别名：同一个概念留两个名字，日后就会有人只改其中一处。

export function dismissTerminalLinkRequest<T extends OpenDestinationRequest>(
  current: T | null,
  requestId: number
): T | null {
  return dismissOpenDestinationRequest(current, requestId)
}

const UNCONFIRMED_SOURCE_FILES: SessionProjectFileContext = { kind: 'unconfirmed', workspaceRoot: '', homeDir: '', issue: 'File navigation for this original source is not confirmed.' }

type TerminalViewProps = {
  session: TerminalSessionSnapshot
  resumeFeedback?: import('./AgentLifecycleFeedback').AgentLifecycleFeedbackProps
  themeId: TerminalThemeId
  // The terminal font size in CSS pixels. Absent falls back to the shipped default (a caller that has
  // not yet read config renders at the same size the terminal always used). A change reaches an already
  // open terminal through the live-refit effect below — the attach effect does not depend on it, so a
  // resize never tears down xterm or replays scrollback.
  fontSize?: number
  interactiveResize: boolean
  // 这一格看不看得见。隐藏的 Tab 仍留在 DOM 里保住 xterm 实例（切回才不必重放），
  // 但它必须停工：不 fit、不 resize、不渲染。默认 true 供创建页等单格场景。
  visible?: boolean
  // The reusable terminal on the create page must not steal focus from the prompt.
  autoFocus?: boolean
  readOnly?: boolean
  linkOrigin?: OpenHttpLinkOrigin
  onObservationRefresh?(refresh: (() => Promise<void>) | null): void
  /** Explicit source uses its own reader and never observer-local Session/file/recovery state. */
  sessionSource?: TerminalSessionSource
  /** The observer's Region occurrence of an original mounted source. This only owns reading. */
  readingPlacement?: TerminalReadingPlacement | undefined
  onRefreshSession?(control: SessionSnapshot['control']): Promise<SessionSnapshot>
}

type TerminalSessionFacts = TerminalSessionSnapshot
type TerminalCommonFacts = Pick<TerminalSessionSnapshot,
  'id' | 'hostId' | 'workspacePath' | 'label' | 'createdAt' | 'updatedAt' |
  'processState' | 'status' | 'latestOutputBytes' | 'nativeService' | 'runUnobserved' | 'interruptionReason'>

/** The terminal lifetime needs these facts, never the Session's retained input/body graphs. */
function terminalSessionFacts(session: TerminalSessionSnapshot): TerminalSessionFacts {
  const common: TerminalCommonFacts = {
    id: session.id, hostId: session.hostId, workspacePath: session.workspacePath, label: session.label,
    createdAt: session.createdAt, updatedAt: session.updatedAt, processState: session.processState,
    status: session.status, latestOutputBytes: session.latestOutputBytes,
    ...(session.nativeService !== undefined ? { nativeService: session.nativeService } : {}),
    ...(session.runUnobserved !== undefined ? { runUnobserved: session.runUnobserved } : {}),
    ...(session.interruptionReason !== undefined ? { interruptionReason: session.interruptionReason } : {})
  }
  if (session.kind === 'terminal') return { ...common, kind: session.kind, providerId: session.providerId, control: session.control }
  return {
    ...common, kind: session.kind, providerId: session.providerId, executorId: session.executorId,
    agentSessionUpdatedAt: session.agentSessionUpdatedAt, control: session.control,
    ...(session.terminalCapability !== undefined ? { terminalCapability: session.terminalCapability } : {}),
    ...(session.terminalOutputChannel !== undefined ? { terminalOutputChannel: session.terminalOutputChannel } : {}),
    ...(session.hookIngressObservation !== undefined ? { hookIngressObservation: session.hookIngressObservation } : {}),
    ...(session.hookDeliveryObservation !== undefined ? { hookDeliveryObservation: session.hookDeliveryObservation } : {})
  }
}

/** Keep full Session props outside the Context retained by terminal IO and cleanup callbacks.
 * A visible parent render can renew a pending caret request even with identical props. */
export const TerminalView = memo(function TerminalView(props: TerminalViewProps) {
  return <TerminalViewOwner {...props} session={terminalSessionFacts(props.session)} />
}, (previous, next) => next.visible === false && shallow(previous, next))

function TerminalViewOwner({
  session,
  themeId,
  fontSize = TERMINAL_FONT_SIZE_DEFAULT,
  interactiveResize,
  visible = true,
  autoFocus = true,
  readOnly = false,
  linkOrigin,
  onObservationRefresh,
  onRefreshSession,
  sessionSource,
  readingPlacement,
  resumeFeedback
}: Omit<TerminalViewProps, 'session'> & { session: TerminalSessionFacts }) {
  const sessions = sessionSource?.sessions ?? api.sessions
  const services = sessionSource?.services ?? runServiceProjection
  const refreshSessionRef = useRef(onRefreshSession)
  refreshSessionRef.current = sessionSource ? control => sessionSource.refresh(control) : onRefreshSession
  const autoFocusRef = useRef(autoFocus)
  autoFocusRef.current = autoFocus
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly
  const nativeService = useRunService(session, services)
  const terminalScope = useMemo(() => ({ sessionIds: [], navigation: false,
    ...(!sessionSource && { terminal: { hostId: session.control.hostId, regionId: linkOrigin?.regionId } })
  }), [sessionSource, session.control.hostId, linkOrigin?.regionId])
  const connectionWarnings = useObservedAppStore('terminal', visible, terminalScope, useShallow(state =>
    terminalConnectionWarnings(sessionSource ? undefined : state.runtimeEndpointWarnings, session.control.hostId)))
  const observationAvailable = connectionWarnings.length === 0
  const hostDocument = useWorkbenchDocument()
  const terminalDocumentRef = useRef<Document | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const observationReaderRef = useRef<(() => AgentMuxTerminalViewObservation | undefined) | null>(null)
  const switchReaderRef = useRef<TabSwitchReader | null>(null)
  const presentation = useWorkbenchBrowserPresentation()
  const reference = presentation.reference
  const displayOrigin: OpenHttpLinkOrigin | undefined = sessionSource ? undefined : linkOrigin && reference ? { ...linkOrigin,
    workspaceId: reference.displayWorkspaceId, tabGroupId: reference.groupId, tabId: reference.tabId } : linkOrigin
  const switchTarget = useMemo(() => !sessionSource && reference && linkOrigin?.regionId ? { ...reference,
    regionId: linkOrigin?.regionId, presentationId: presentation.projection?.presentationId ?? presentation.surface ?? 'space' } : null,
  [sessionSource, reference?.displayWorkspaceId, reference?.groupId, reference?.tabId, linkOrigin?.regionId, presentation.projection?.presentationId, presentation.surface])
  const switchControlId = session.control.kind === 'agent' ? session.control.agentSessionId : session.control.runId
  useLayoutEffect(() => {
    if (!switchTarget) return
    // The display can change owners without replacing xterm. Retire its pending frame independently.
    const owner = tabSwitchIdentity(session)
    return tabSwitchObservation.registerTerminal(switchTarget, () => {
      const facts = switchReaderRef.current?.()
      return facts && !tabSwitchIdentityChanged(owner, facts) ? facts : null
    })
  }, [switchTarget, session.id, session.hostId, session.control.hostId, session.control.kind, switchControlId, session.control.run.runId])
  const inputGeometryRef = useRef<TerminalInputGeometry | null>(null)
  const refreshObservationRef = useRef<(() => Promise<void>) | null>(null)
  const initialObservationVisibilityRef = useRef<((visible: boolean) => void) | null>(null)
  const onObservationRefreshRef = useRef(onObservationRefresh)
  onObservationRefreshRef.current = onObservationRefresh
  const webglVisibilityRef = useRef<((visible: boolean) => void) | null>(null)
  const viewportRef = useRef<TerminalViewportSynchronizer | null>(null)
  const viewportMemoryRef = useRef<TerminalViewportMemory>({ kind: 'latest' })
  const viewportMemoryMarkerRef = useRef<{ terminal: Terminal; buffer: IBuffer; marker: IMarker } | null>(null)
  // The caret request whose one-time reveal of the live output already ran.
  const revealedCaretNonceRef = useRef<number | null>(null)
  const followLatestRef = useRef<(() => void) | null>(null)
  const terminalGenerationRef = useRef(0)
  const nextLinkRequestIdRef = useRef(0)
  const linkRequestRef = useRef<TerminalLinkRequest | null>(null)
  /** linkOrigin is a prop; the attach effect only re-runs on runId/session, so read it fresh
   * through a ref when the modifier fast-path opens a link from inside the effect closure. */
  const linkOriginRef = useRef(linkOrigin)
  linkOriginRef.current = sessionSource ? undefined : linkOrigin
  const readingRegionId = readingPlacement?.regionId ?? (sessionSource ? undefined : linkOrigin?.regionId)
  const readingSessionId = readingPlacement?.workbenchSessionId ?? session.id
  const readingRuntimeId = readingPlacement?.runtimeId
  const readingTabId = useRef<string | undefined>(undefined)
  readingTabId.current = readingPlacement?.tabId ?? linkOriginRef.current?.tabId
  const displayOriginRef = useRef(displayOrigin)
  displayOriginRef.current = displayOrigin
  const presentationRef = useRef(presentation)
  presentationRef.current = presentation
  /** Where the current press began, so a drag that ends over a link is not mistaken for a click. */
  const linkPressRef = useRef<{ x: number; y: number; altKey: boolean; fileContext: SessionProjectFileContext } | null>(null)
  const cancelLinkPreviewRef = useRef<(() => void) | null>(null)
  const linkPreviewElementRef = useRef<HTMLDivElement>(null)
  const interactiveResizeRef = useRef(interactiveResize)
  interactiveResizeRef.current = interactiveResize
  // Font size is a prop the attach effect must NOT depend on (a change must not rebuild xterm and
  // replay scrollback). The attach effect reads the current value through this ref at construction; a
  // live change is applied by the dedicated effect below.
  const fontSizeRef = useRef(fontSize)
  fontSizeRef.current = fontSize
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  // canControlRun 随 processState 翻转，但 attach effect 不能依赖它——否则同 runId 的
  // 状态跳变（exit/interrupt/recovery）会整块拆/重建 xterm 并回放 scrollback，造成卡顿闪屏。
  // 用 ref 让输入 guard / resize gate 跨状态保持响应，同时不触发 effect 重挂。
  const canControlRun = session.processState === 'running'
  const canControlRunRef = useRef(canControlRun)
  canControlRunRef.current = canControlRun
  // A pending semantic request belongs to its card; it cannot close the native terminal.
  const visibleSinceRef = useRef<number | null>(visible ? Date.now() : null)
  useLayoutEffect(() => { visibleSinceRef.current = visible ? Date.now() : null }, [visible])
  const acceptsInput = true
  const acceptsInputRef = useRef(acceptsInput)
  acceptsInputRef.current = acceptsInput
  const searchOwnerRef = useRef<(TerminalSearchOwner & { setVisible(visible: boolean): void }) | null>(null)
  const pasteTargetRef = useRef<TerminalPasteTarget | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  /**
   * 右键那一刻 xterm 的鼠标上报模式——复制三合一失效的**根因取值**。
   *
   * 为什么是 state 而不是每次渲染读 `terminal.modes.mouseTrackingMode`：那是个 getter，PTY 里的 TUI
   * 随时切换（DECSET ?1000/?1002/?1003），xterm 不为它发 React 能订阅的事件。渲染期读到的值与用户
   * 右键那一刻的值可以不同，于是提示会说错话。这里在**右键手势本身**里采样——那正是菜单即将打开的
   * 时刻。
   *
   * 初值 'none'（不压制、不提示）：还没右键过就没有可信的模式，不猜。
   */
  const [mouseTrackingMode, setMouseTrackingMode] = useState<MouseTrackingMode>('none')
  const [pathActions, setPathActions] = useState<TerminalFileMenuAction[] | null>(null)
  const [hydrating, setHydrating] = useState(true)
  /**
   * 揭示是被我们自己的步骤逼出来的，而不是走通了（`lib/terminal-reveal.ts`）。
   *
   * 独立于 `hydrating`：揭示之后 `hydrating` 就是假，无从区分"正常走完"与"到点硬揭示"，
   * 而后者必须留下一条告示——只揭示不说话就是静默降级（RED-LINES.md《降级如何表达》）。
   */
  const [revealOverdue, setRevealOverdue] = useState(false)
  const [liveOutputReady, setLiveOutputReady] = useState(false)
  useTerminalKeyframe(rootRef, terminalRef, visible && !readOnly && !sessionSource && !hydrating && liveOutputReady &&
    observationAvailable && !interactiveResize && session.control.kind === 'agent' && session.control.hostId === 'local' &&
    session.processState === 'running' && session.status.state === 'working' ? session.control.agentSessionId : undefined,
  session.control.run.runId)
  useLayoutEffect(() => {
    if (switchTarget) tabSwitchObservation.observe(switchTarget)
  }, [switchTarget, visible, hydrating, liveOutputReady, readOnly, canControlRun])
  const [attachFailed, setAttachFailed] = useState(false)
  const [sessionRefreshFailure, setSessionRefreshFailure] = useState<string | null>(null)
  const [attachmentFailure, setAttachmentFailure] = useState<{ step: string; message: string } | null>(null)
  const writeObservationScope = JSON.stringify([session.control.hostId, session.id, session.control.run.runId])
  const [writeObservationFailure, setWriteObservationFailure] = useState<{ scope: string; step: string; message: string } | null>(null)
  const [unclassifiedReplyThrough, setUnclassifiedReplyThrough] = useState<number | null>(null)
  const processStateRef = useRef(session.processState)
  processStateRef.current = session.processState
  const [refreshingObservation, setRefreshingObservation] = useState(false)
  const recoverVanishedRunRef = useRef<string | null>(null)
  const [hasOutput, setHasOutput] = useState(false)
  const [replayGap, setReplayGap] = useState(false)
  const [runtimeHistoryGap, setRuntimeHistoryGap] = useState(false)
  const noticeScope = JSON.stringify(['terminal', session.hostId, session.id, session.control.run])
  const [historyResult, setHistoryRead] = useState<{ scope: string; read: TerminalHistoryRead } | null>(null)
  const historyRead = historyResult?.scope === noticeScope ? historyResult.read : null
  const historyAction = useRef<((action: 'read' | 'close') => void) | null>(null)
  const historyReadFailure = historyRead !== null && historyRead.page?.end !== historyRead.throughByte
  const [readingPositionUnavailable, setReadingPositionUnavailable] = useState(false)
  const [historyPolicyFailure, setHistoryPolicyFailure] = useState<string | null>(null)
  const [historyBoundary, setHistoryBoundary] = useState<string | null>(null)
  const observingHistoryBoundary = useRef(false)
  const refreshHistoryBoundary = useCallback((terminal: Terminal) => {
    if (observingHistoryBoundary.current && visibleRef.current) {
      setHistoryBoundary(terminalHistoryBoundary(terminal.buffer.active, terminal.rows, terminal.options.scrollback!))
    }
  }, [])
  const observeHistoryBoundary = useCallback(() => {
    observingHistoryBoundary.current = true
    if (terminalRef.current) refreshHistoryBoundary(terminalRef.current)
    return () => { observingHistoryBoundary.current = false }
  }, [refreshHistoryBoundary])
  const [replaySizeUnknown, setReplaySizeUnknown] = useState(false)
  const [parserIssue, setParserIssue] = useState<'grid' | 'unicode' | null>(null)
  const [continuationAbsence, setContinuationAbsence] = useState<TerminalContinuationAbsence | null>(null)
  const [viewportSyncFailed, setViewportSyncFailed] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchToggles, setSearchToggles] = useState<TerminalSearchToggles>(DEFAULT_TERMINAL_SEARCH_TOGGLES)
  // 「为什么这次没搜」——只在用户需要知道时有值（正则还没打完）。空查询不给理由。
  const [searchNotice, setSearchNotice] = useState<string | undefined>(undefined)
  // 「第 3 个 / 共 47 个」。与 notice 分开两格：notice 说的是这次**没搜**，计数说的是搜到了什么，
  // 两者可以同时有话说（上一轮搜到 47 条、这一轮正则还没打完），挤在一格里会互相盖掉。
  const [searchCount, setSearchCount] = useState<string | undefined>(undefined)
  const [linkRequest, setLinkRequest] = useState<TerminalLinkRequest | null>(null)
  const [linkPreview, setLinkPreview] = useState<TerminalLinkPreview | null>(null)
  function clearLinkPreview(): void {
    cancelLinkPreviewRef.current?.()
  }
  useLayoutEffect(() => {
    const popup = linkPreviewElementRef.current, terminal = terminalRef.current
    if (!linkPreview || !popup) return
    const screen = rootRef.current?.querySelector('.xterm-screen')
    if (!terminal || !screen || !visibleRef.current || terminalLinkReadoutOverlapsText(
      terminal.buffer.active, terminal.cols, terminal.rows, screen.getBoundingClientRect(), popup.getBoundingClientRect()
    )) {
      clearLinkPreview()
      return
    }
    popup.style.visibility = 'visible'
  }, [linkPreview])
  useLayoutEffect(clearLinkPreview, [fontSize])
  const regionCaretFocus = useObservedAppStore('terminal', visible, terminalScope, state =>
    !sessionSource && regionCaretFocusTargets(state.regionCaretFocus, linkOrigin?.regionId) ? state.regionCaretFocus : null)
  const selectFileContext = useMemo(() => sessionSource ? null : createSessionProjectFileContextSelector(session.id,
    { ...displayOrigin, workspaceId: displayOrigin?.workspaceId ?? '', sessionId: session.id }, currentCoreSpatialGraph),
  [sessionSource, session.id, displayOrigin?.workspaceId, displayOrigin?.tabGroupId, displayOrigin?.tabId, displayOrigin?.regionId])
  useLayoutEffect(() => {
    if (!selectFileContext || session.kind !== 'agent') return
    return observeTerminalAssociation(session.id, state => selectFileContext.observeAssociation(state, 'release'))
  }, [session.kind, session.id, selectFileContext])
  const fileContextSelectorRef = useRef(selectFileContext)
  fileContextSelectorRef.current = selectFileContext
  const fileSessionRef = useRef(session)
  fileSessionRef.current = session
  const readFileContext = () => fileContextSelectorRef.current?.(useAppStore.getState()) ?? UNCONFIRMED_SOURCE_FILES
  const localFileSource = useRef(false)
  localFileSource.current = !sessionSource && session.hostId === 'local' && session.control.hostId === 'local'
  const linkScope = (context = readFileContext()): TerminalLinkScope => {
    const { config } = useAppStore.getState(), current = fileSessionRef.current
    const workspaceRoot = sessionSource ? current.workspacePath : context.workspaceRoot || workspaceRootForPath(config, current) || ''
    const workspaces = localFileSource.current && linkOriginRef.current && context.placement?.resource.hostId === 'local'
      ? config?.workspaces : undefined
    return { workspaceRoot, homeDir: context.homeDir,
      ...(workspaces ? { registeredWorkspaces: terminalLocalWorkspaceIndex(workspaces) } : {}) }
  }
  function registeredFileContext(file: TerminalPathLink, origin: OpenHttpLinkOrigin): SessionProjectFileContext {
    const owner = file.workspace!
    const current = resolveTerminalLinkPath(terminalFileLabel(file), linkScope())
    const workspace = useAppStore.getState().config?.workspaces.find(item =>
      item.id === owner.id && item.path === owner.path && item.hostId === 'local')
    if (!workspace || current?.workspace?.id !== owner.id || current.workspace.path !== owner.path || current.path !== file.path) {
      throw new Error('The registered file Workspace changed. Choose the original path again.')
    }
    const spaceId = directoryIdentity(workspace.hostId, workspace.repoPath ?? workspace.path)
    return { kind: 'session', workspaceRoot: workspace.path, homeDir: '', workspaceId: workspace.id,
      placement: { displayWorkspaceId: origin.workspaceId, resource: { hostId: workspace.hostId, path: workspace.path },
        space: { spaceId, zoneId: workspaceZoneId(spaceId, workspace.id) } } }
  }
  const isMac = isMacPlatform()

  function releaseViewportMemoryMarker(terminal?: Terminal): void {
    const retained = viewportMemoryMarkerRef.current
    if (!retained || (terminal && retained.terminal !== terminal)) return
    retained.marker.dispose()
    viewportMemoryMarkerRef.current = null
  }

  function rememberViewport(terminal: Terminal): void {
    releaseViewportMemoryMarker()
    const buffer = terminal.buffer.active
    const remembered = rememberTerminalViewport(buffer.viewportY, buffer.baseY)
    viewportMemoryRef.current = remembered
    if (buffer.type === 'normal' && remembered.kind === 'line') {
      const marker = terminal.registerMarker(remembered.line - buffer.baseY - buffer.cursorY)
      if (marker) viewportMemoryMarkerRef.current = { terminal, buffer, marker }
    }
  }

  function restoreRememberedViewport(terminal: Terminal): void {
    const retained = viewportMemoryMarkerRef.current
    if (retained?.terminal === terminal && retained.buffer === terminal.buffer.active) {
      // Public markers follow full-buffer trimming while this Region is covered.
      // If that retained line was evicted, resume at the first available line.
      viewportMemoryRef.current = { kind: 'line', line: Math.max(0, retained.marker.line) }
    }
    applyTerminalViewport(terminal, viewportMemoryRef.current)
  }

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus()
  }, [searchOpen])

  function consumeCaretFocus(): void {
    if (sessionSource) return
    const request = useAppStore.getState().regionCaretFocus
    if (!regionCaretFocusTargets(request, linkOriginRef.current?.regionId)) return
    if (!visibleRef.current) return
    const search = request.target === 'terminal' ? null : searchInputRef.current
    const target = search ?? terminalRef.current
    if (!target) return
    const element = search ?? terminalRef.current?.element
    if (!element?.isConnected || element.closest('[inert]')) return
    // An explicit handoff shows where the live prompt is, once. It replaces the remembered reading
    // position too, so the visibility restore of a just-revealed terminal lands on the same line;
    // a later focus retry for the same request never pulls a reader back down.
    if (!search && request.reveal === 'latest' && revealedCaretNonceRef.current !== request.nonce) {
      revealedCaretNonceRef.current = request.nonce
      followLatestRef.current?.()
    }
    target.focus()
    // A retained View can still be in its private parking host when this child mounts.
    // focus() is a request, not confirmation; preserve the same intent until its actual
    // visible host can receive the caret. A later navigation replaces/clears the nonce.
    if (element.contains(element.ownerDocument.activeElement)) useAppStore.getState().clearRegionCaretFocus(request.nonce)
  }

  useEffect(() => {
    if (!regionCaretFocusTargets(regionCaretFocus, linkOrigin?.regionId)) return
    const nonce = regionCaretFocus.nonce
    const ownerWindow = hostDocument.defaultView!
    let observer: MutationObserver | undefined
    let frame: number | undefined
    const previousFocus = hostDocument.activeElement
    const onLaterFocus = (event: FocusEvent): void => {
      const target = event.target
      if (target === previousFocus || target === hostDocument.body || target === hostDocument.documentElement ||
        target instanceof ownerWindow.Node && terminalRef.current?.element?.contains(target)) return
      useAppStore.getState().clearRegionCaretFocus(nonce)
      dispose()
    }
    const onLaterInput = (event: Event): void => {
      const target = event.target
      if (target instanceof ownerWindow.Node && terminalRef.current?.element?.contains(target)) return
      useAppStore.getState().clearRegionCaretFocus(nonce)
      dispose()
    }
    const dispose = (): void => {
      observer?.disconnect()
      hostDocument.removeEventListener('focusin', onLaterFocus)
      hostDocument.removeEventListener('keydown', onLaterInput)
      hostDocument.removeEventListener('pointerdown', onLaterInput)
      if (frame !== undefined) ownerWindow.cancelAnimationFrame(frame)
    }
    const attempt = (): void => {
      // An old effect must neither focus nor consume a later navigation's request.
      if (useAppStore.getState().regionCaretFocus?.nonce !== nonce) return dispose()
      consumeCaretFocus()
      if (useAppStore.getState().regionCaretFocus?.nonce !== nonce) dispose()
    }
    attempt()
    if (useAppStore.getState().regionCaretFocus?.nonce !== nonce) return
    // Only this exact pending consumer observes body attachment/inert changes, until
    // its request succeeds or is replaced. Ordinary terminals have no observer here.
    hostDocument.addEventListener('focusin', onLaterFocus)
    hostDocument.addEventListener('keydown', onLaterInput)
    hostDocument.addEventListener('pointerdown', onLaterInput)
    observer = new ownerWindow.MutationObserver(attempt)
    observer.observe(hostDocument.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] })
    frame = ownerWindow.requestAnimationFrame(attempt)
    return dispose
  }, [regionCaretFocus, visible, searchOpen, hydrating, hostDocument, linkOrigin?.regionId])

  function focusUnclaimedTerminal(terminal: Terminal): void {
    const element = terminal.element
    if (!autoFocusRef.current || !visibleRef.current || !element?.isConnected || element.closest('[inert]')) return
    const { activeElement, body, documentElement } = element.ownerDocument
    if (activeElement === null || activeElement === body || activeElement === documentElement) terminal.focus()
  }

  useLayoutEffect(() => {
    // reveal() schedules a commit. Before this commit, the actual xterm host is
    // still visibility:hidden and cannot receive the caret after a split remount.
    const terminal = terminalRef.current
    if (terminal && !hydrating) focusUnclaimedTerminal(terminal)
  }, [hydrating])

  useLayoutEffect(() => {
    const terminal = terminalRef.current, root = rootRef.current
    if (!terminal || !root || terminalDocumentRef.current === root.ownerDocument) return
    // Adopt only the retained public view. Attachment, parser, buffer and input owner stay alive.
    rememberViewport(terminal)
    webglVisibilityRef.current?.(false)
    viewportRef.current?.setVisible(false)
    terminal.open(root)
    terminalDocumentRef.current = root.ownerDocument
    viewportRef.current?.synchronizeCellMetrics()
    viewportRef.current?.setVisible(visibleRef.current)
    webglVisibilityRef.current?.(visibleRef.current)
    consumeCaretFocus()
  }, [hostDocument])

  useLayoutEffect(() => {
    viewportRef.current?.setInteractiveResize(interactiveResize)
  }, [interactiveResize])

  // Palette updates preserve the original terminal, buffer, viewport, selection and Attachment.
  useEffect(() => {
    const apply = () => { if (terminalRef.current) terminalRef.current.options.theme = terminalTheme(themeId) }
    if (themeId === 'workspace') return observeThemePalette(apply)
    apply()
    return undefined
  }, [themeId])

  // Live font-size application. The attach effect already built xterm at the current size, so this must
  // not fire on mount — only when the user changes the size on an already-open terminal. Setting
  // `terminal.options.fontSize` alone is not enough: xterm re-measures the glyph but the grid (cols/rows)
  // and the retained PTY still disagree until something refits. That refit goes through the ONE existing
  // owner — `synchronizeCellMetrics` clears the wobble baseline (a deliberate cell-metric change is not
  // jitter) and re-enters the settled-size path — never a second fit/resize implementation here.
  const fontSizeMountedRef = useRef(false)
  useEffect(() => {
    if (!fontSizeMountedRef.current) {
      fontSizeMountedRef.current = true
      return
    }
    const terminal = terminalRef.current
    if (!terminal) return
    terminal.options.fontSize = fontSize
    viewportRef.current?.synchronizeCellMetrics()
  }, [fontSize])

  useLayoutEffect(() => {
    const terminal = terminalRef.current
    if (!visible) clearLinkPreview()
    if (!visible && terminal) {
      rememberViewport(terminal)
      // Retain the semantic link target, releasing any cached graph and layout inputs.
      fileContextSelectorRef.current?.observeAssociation(useAppStore.getState(), 'release')
    }
    if (terminal) terminal.options.renderRowsEnabled = visible
    searchOwnerRef.current?.setVisible(visible)
    webglVisibilityRef.current?.(visible)
    viewportRef.current?.setVisible(visible)
    initialObservationVisibilityRef.current?.(visible)
    if (!visible || !terminal) return
    refreshHistoryBoundary(terminal)
    // Restore after the synchronizer's first visibility frame as well: fit/resize can otherwise
    // move xterm's DOM viewport before the user sees the reactivated Region.
    const restore = () => {
      if (!visibleRef.current || terminalRef.current !== terminal) return
      restoreRememberedViewport(terminal)
      terminal.refresh(0, terminal.rows - 1)
    }
    restore()
    const ownerWindow = terminal.element!.ownerDocument.defaultView!
    const host = rootRef.current!
    let laterIntent = false
    const stopObserving = observeTerminalReadingIntent(host, () => { laterIntent = true })
    const frame = ownerWindow.requestAnimationFrame(() => {
      if (!laterIntent) restore()
      stopObserving()
      releaseViewportMemoryMarker(terminal)
    })
    return () => {
      ownerWindow.cancelAnimationFrame(frame)
      stopObserving()
      releaseViewportMemoryMarker(terminal)
    }
  }, [visible, hostDocument, refreshHistoryBoundary])

  // 变为 running 时启动 live 视口同步。attach effect 不再随 processState 重挂，
  // 所以这条独立小 effect 覆盖"attach 时非 running、随后恢复运行"的场景。
  // startLiveSynchronization 幂等（this.live 卫），重复调用无副作用。
  useEffect(() => {
    if (canControlRun) void viewportRef.current?.startLiveSynchronization().catch(() => {})
  }, [canControlRun])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    // A const the closures below can capture without TypeScript re-widening it to null.
    const terminalRoot = root
    const terminalGeneration = ++terminalGenerationRef.current
    const performanceOwner = {
      hostId: session.control.hostId,
      sessionId: session.control.kind === 'agent' ? session.control.agentSessionId : session.id,
      runId: session.control.run.runId,
      instanceId: rendererPerformance.allocateTerminalInstance()
    } as const
    let linkPreviewWrites = 0
    viewportMemoryRef.current = { kind: 'latest' }
    setHydrating(true)
    setRevealOverdue(false)
    // A Region can keep this component mounted while its Run changes (for example after a
    // continuity recovery).  The previous Run may already have completed the replay-to-live
    // handoff; reset the presentation bit before the new attachment starts so a stalled handoff
    // cannot be reported as ready or accidentally invite input.
    setLiveOutputReady(false)
    setAttachFailed(false)
    setAttachmentFailure(null)
    setSessionRefreshFailure(null)
    setWriteObservationFailure(null)
    setUnclassifiedReplyThrough(null)
    setRefreshingObservation(false)
    setHasOutput(false)
    setReplayGap(false)
    setRuntimeHistoryGap(false)
    setHistoryRead(null)
    setReadingPositionUnavailable(false)
    setHistoryPolicyFailure(null)
    setHistoryBoundary(null)
    setReplaySizeUnknown(false)
    setParserIssue(null)
    setContinuationAbsence(null)
    setViewportSyncFailed(false)
    setPathActions(null)
    let incidents: ReturnType<typeof createClientIncidentRecorder> | undefined
    let renderCallbacks = 0, writeCompletions = 0
    const writeCost = () => ({ started: 0, completed: 0, bytes: 0, stringCodeUnits: 0,
      callbackWall: { count: 0, totalMs: 0, maxMs: 0 } })
    const writes = { live: writeCost(), history: writeCost(), checkpoint: writeCost() }
    const terminal = new Terminal({
      ...terminalOptions(themeId, fontSizeRef.current),
      vtExtensions: { kittyKeyboard: 'state-only' },
      renderRowsEnabled: visibleRef.current,
      scrollback: 5_000
    })
    const fit = new FitAddon()
    function activateFileLink(match: TerminalPathLink, context: SessionProjectFileContext): void {
      const displayOrigin = displayOriginRef.current
      if (!displayOrigin || !linkOriginRef.current) return
      if (context !== readFileContext()) {
        reportError(new Error('The original file resource changed. Choose the link again to confirm its target.'))
        return
      }
      const workspaceId = context.workspaceId ?? context.project?.workspaceId
      const location = match.line === undefined ? undefined : { line: match.line, ...(match.column === undefined ? {} : { column: match.column }) }
      if (match.workspace) {
        try {
          const target = registeredFileContext(match, displayOrigin)
          const group = displayOrigin.tabGroupId ? { displayWorkspaceId: displayOrigin.workspaceId, groupId: displayOrigin.tabGroupId } : undefined
          void openSessionFileLink(displayOrigin, target, match.path, location, 'tab', presentationRef.current.surface,
            presentationRef.current, group).catch(reportError)
        } catch (error) { reportError(error) }
        return
      }
      const path = sessionFileResourcePath(context, match.path)
      void openTerminalFileLink({
        link: { ...match, path },
        local: !sessionSource && workspaceId !== undefined && context.placement?.resource.hostId === 'local',
        openSystem: file => api.files.openSystem({ kind: 'workspace', workspaceId: workspaceId!, path: file }),
        openFile: async link => {
          const origin = { ...displayOrigin, sessionId: displayOrigin.sessionId ?? session.id }
          const state = useAppStore.getState()
          const presentation = presentationRef.current
          const local = presentation.surface === 'mote' || presentation.surface === 'survey'
          const focus = presentation.surface === 'focus' || presentation.surface === undefined && state.mainSurface === 'agents'
          const destination = local || focus && resolveFocusLinkDestination(state.config?.focus?.linkDestination) === 'region' ? 'right' : 'tab'
          const filePresentation = { ...presentation, ...(presentation.onSelectRegion ? { onSelectRegion: (regionId: string) => {
            const current = presentationRef.current
            const parent = (value: WorkbenchPresentation) => value.reference ? { ...value.reference, regionId: origin.regionId! } : null
            const heldParent = parent(presentation), currentParent = parent(current)
            if (current.surface !== presentation.surface || (heldParent ? !sameWorkbenchProjectionSelection(currentParent, heldParent) : currentParent !== null)) return
            current.onSelectRegion?.(regionId)
          } } : {}) }
          await openSessionFileLink(origin, context, link.path, location, destination, presentation.surface, filePresentation)
        }
      }).catch(reportError)
    }

    function activateLink(event: MouseEvent, target: TerminalLinkTarget, context: SessionProjectFileContext): void {
      clearLinkPreview()
      const origin = linkPressRef.current
      linkPressRef.current = null
      if (!isTerminalLinkClick({
        button: event.button,
        contextMenu: isMac && event.ctrlKey,
        origin,
        release: { x: event.clientX, y: event.clientY },
        hasSelection: terminal.hasSelection()
      })) return
      if (target.kind === 'file') {
        if (origin && origin.fileContext !== context) {
          reportError(new Error('The original file resource changed. Choose the link again to confirm its target.'))
          return
        }
        activateFileLink(target.file, context)
        return
      }
      if (target.kind === 'unsupported') {
        reportError(new Error('This terminal link uses an unsupported protocol or its file target is outside the original Workspace. Copy its original address to open it in the appropriate application.'))
        return
      }
      const { url } = target
      if (target.kind === 'object') {
        // Alt+primary belongs to xterm's TUI mouse passthrough.
        if (origin?.altKey || event.altKey) return
        if (sessionSource) {
          let qualified = false
          try { const address = parseAmuxObjectLink(url); qualified = address.kind === 'host' && address.runtimeId !== undefined && address.resource !== undefined } catch { /* Unqualified source identities stay with their original source. */ }
          if (!qualified) {
            reportError(new Error('This link belongs to the original source. Copy its address; navigation from this view is not confirmed.'))
            return
          }
        }
        const source = displayOriginRef.current
        const occurrence = source?.tabId && source.regionId && source.tabGroupId
          ? { displayWorkspaceId: source.workspaceId, groupId: source.tabGroupId, tabId: source.tabId, regionId: source.regionId }
          : undefined
        void (occurrence ? api.ui.openObjectLink(url, { occurrence }) : api.ui.openObjectLink(url)).catch(reportError)
        return
      }
      if (sessionSource) {
        const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '')
        const loopback = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' ||
          /^127\.\d+\.\d+\.\d+$/.test(host) || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host)
        if (loopback) {
          reportError(new Error('This address refers to the original Agent device. Copy the address or open it on that device; opening it on this device is unconfirmed.'))
          return
        }
      }
      if (!displayOriginRef.current) {
        void api.ui.openExternal(url).catch(reportError)
        return
      }
      if (terminalLinkModifierOpensSystemBrowser(event, isMac)) {
        void useAppStore.getState().openHttpLink(displayOriginRef.current, url, 'system', presentationRef.current).catch(reportError)
        return
      }
      const request = {
        id: ++nextLinkRequestIdRef.current, url, x: event.clientX, y: event.clientY, terminalGeneration,
        origin: displayOriginRef.current, presentation: presentationRef.current
      }
      linkRequestRef.current = request
      setLinkRequest(request)
    }

    function hoverLink(event: MouseEvent, target: TerminalLinkTarget): void {
      if (target.kind === 'unsupported') return
      if (target.kind === 'file') {
        const { file } = target
        const label = terminalFileLabel(file) + (file.line === undefined ? '' : ':' + file.line + (file.column === undefined ? '' : ':' + file.column))
        let system: 'local' | 'unavailable' | false = false
        if (isSystemArtifactPath(file.path)) {
          const context = readFileContext()
          const workspaceId = context.workspaceId ?? context.project?.workspaceId
          system = !sessionSource && workspaceId !== undefined && context.placement?.resource.hostId === 'local' ? 'local' : 'unavailable'
        }
        showLinkPreview(event, { kind: 'file', label, system })
      } else {
        showLinkPreview(event, target)
      }
    }

    // The built-in OSC provider still owns its native mouse arbitration. The
    // bounded provider below recovers one-cell declarations the native scan misses.
    terminal.options.linkHandler = {
      allowNonHttpProtocols: true,
      activate: (event, uri) => {
        const context = readFileContext()
        activateLink(event, resolveTerminalDeclaredLink(uri, linkScope(context)), context)
      },
      hover: (event, uri) => hoverLink(event, resolveTerminalDeclaredLink(uri, linkScope())),
      leave: leaveLinkPreview
    }
    function leaveLinkPreview(): void {
      if (terminalRef.current === terminal) clearLinkPreview()
    }

    // One hover owns the delay and both listeners until it is cancelled.
    // A callback retained by a previous hover cannot dismiss its replacement.
    function showLinkPreview(event: MouseEvent, preview: TerminalLinkPreviewContent): void {
      if (terminalRef.current !== terminal) return
      clearLinkPreview()
      if (event.buttons !== 0 || !visibleRef.current || terminal.hasSelection() || linkPreviewWrites > 0) return
      const pointerY = event.clientY
      const selection = terminal.onSelectionChange(cancel)
      const scroll = terminal.onScroll(cancel)
      const release = resourceOwners.acquireListeners(2)
      cancelLinkPreviewRef.current = cancel
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        if (cancelLinkPreviewRef.current !== cancel) return
        if (!visibleRef.current || terminal.hasSelection() || linkRequestRef.current || linkPreviewWrites > 0) return cancel()
        const rect = terminalRoot.getBoundingClientRect()
        // Two short readout lines need space away from the hovered row in very short splits.
        if (rect.height < 80) return cancel()
        const placement = pointerY < rect.top + rect.height / 2 ? 'bottom' : 'top'
        timer = null
        setLinkPreview({ ...preview, placement })
      }, 350)

      function cancel(): void {
        if (cancelLinkPreviewRef.current !== cancel) return
        cancelLinkPreviewRef.current = null
        if (timer !== null) clearTimeout(timer)
        else {
          // Hide synchronously before xterm paints newer bytes or geometry.
          if (linkPreviewElementRef.current) linkPreviewElementRef.current.style.visibility = 'hidden'
          setLinkPreview(null)
        }
        try { selection.dispose() } catch (error) { reportError(error) }
        try { scroll.dispose() } catch (error) { reportError(error) }
        release()
      }
    }
    function recordWriteObservationFailure(step: string, error: unknown): void {
      if (disposed) return
      const message = presentError(error).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
      setWriteObservationFailure(current => current?.scope === writeObservationScope && current.step === step && current.message === message
        ? current : { scope: writeObservationScope, step, message })
    }
    async function writeTerminal(data: string | Uint8Array, cause: RendererTerminalWriteContext['cause']): Promise<void> {
      const observationVisible = visibleRef.current
      const observationRegion = linkOriginRef.current?.regionId ?? null
      let observationStarted: number | undefined
      try { observationStarted = rendererPerformance.start() }
      catch (error) { recordWriteObservationFailure('Measuring terminal write start', error) }
      linkPreviewWrites++
      if (cancelLinkPreviewRef.current && terminalRef.current === terminal) cancelLinkPreviewRef.current()
      const cost = writes[cause]
      cost.started++
      if (typeof data === 'string') cost.stringCodeUnits += data.length
      else cost.bytes += data.byteLength
      try {
        await oscHandlers.write(data, cause === 'live')
        writeCompletions++
        cost.completed++
        if (observationStarted !== undefined) {
          try {
            const elapsed = Math.max(0, rendererPerformance.start() - observationStarted)
            cost.callbackWall.count++
            cost.callbackWall.totalMs += elapsed
            cost.callbackWall.maxMs = Math.max(cost.callbackWall.maxMs, elapsed)
          } catch (error) {
            recordWriteObservationFailure('Measuring terminal write completion', error)
          }
        }
      } finally {
        // Observation cannot replace a parser result, including its original rejection.
        linkPreviewWrites--
        if (observationStarted !== undefined) {
          try {
            rendererPerformance.terminalWrite(observationVisible, data, observationStarted, performanceOwner, observationRegion, cause)
          } catch (error) {
            recordWriteObservationFailure('Recording terminal write diagnostics', error)
          }
        }
      }
    }
    terminal.loadAddon(fit)
    terminal.open(root)
    let imagesActive = false
    try {
      activateTerminalImages(terminal)
      imagesActive = true
    } catch (error) {
      reportError(new Error('Terminal inline graphics unavailable. Text and input remain available.', { cause: error }))
    }
    terminalDocumentRef.current = root.ownerDocument
    terminalRef.current = terminal

    // 宽度表必须在**任何回放字节写入之前**激活：单元格宽度在字节写入那一刻按当时的
    // Unicode 版本定型，先写进去的 CJK/emoji 会按默认的 v6 宽度串行，之后再切版本也救不回来。
    // 所以这一步紧跟 open()、排在下面 attach 里首个 replay write 之前。返回值就地断言，
    // 把"只 load 没激活"（loadAddon 只登记版本、不改 activeVersion）这种静默失效挡在启动期。
    // 这个 addon 的 dispose 是空操作、不持有任何可泄漏资源，故不计入下方的 addon owner 账。
    const unicodeMatches = activateTerminalUnicodeWidth(terminal) === UNICODE_WIDTH_VERSION
    if (!unicodeMatches) setParserIssue('unicode')

    // One bounded native-cell window supplies the same bare and declared targets
    // used by the context menu, without reading the filesystem or original history.
    const links = terminal.registerLinkProvider({
      provideLinks: (row, callback) => {
        const context = readFileContext()
        const matches = terminalLinksAtRow(terminal, row, linkScope(context)).filter(({ target }) => target.kind !== 'file' || linkOriginRef.current)
        callback(matches.length ? matches.map(({ target, range }) => ({
          range,
          text: target.kind === 'file' ? terminalFileLabel(target.file) : target.kind === 'unsupported' ? target.uri : target.url,
          activate: event => activateLink(event, target, context),
          hover: event => hoverLink(event, target),
          leave: leaveLinkPreview
        })) : undefined)
      }
    })

    const resourceOwners = acquireTerminalResourceOwners({
      hasImageAddon: imagesActive,
      listeners: 8
    })
    let search: {
      addon: SearchAddon
      counter: { dispose(): void }
      releaseAddon: () => void
      releaseListener: () => void
    } | null = null
    const searchOwner: NonNullable<typeof searchOwnerRef.current> = {
      acquire() {
        if (search) return search.addon
        // SearchAddon subscribes to parsed output as soon as it is loaded.
        const addon = new SearchAddon({ highlightLimit: TERMINAL_SEARCH_HIGHLIGHT_LIMIT })
        addon.setAutoRefresh(visibleRef.current)
        terminal.loadAddon(addon)
        search = {
          addon,
          counter: subscribeTerminalSearchCount(addon, setSearchCount),
          releaseAddon: resourceOwners.acquireAddon(),
          releaseListener: resourceOwners.acquireListeners(1)
        }
        return addon
      },
      setVisible(shown) { search?.addon.setAutoRefresh(shown) },
      release() {
        const active = search
        search = null
        if (!active) return
        let failure: { error: unknown } | undefined
        try { active.counter.dispose(); active.releaseListener() }
        catch (error) { failure = { error } }
        try { active.addon.dispose(); active.releaseAddon() }
        catch (error) { failure ??= { error } }
        if (failure) throw failure.error
      }
    }
    searchOwnerRef.current = searchOwner
    let webgl: WebglAddon | null = null
    let webglContextLoss: { dispose(): void } | null = null
    let releaseWebglAccounting: (() => void) | undefined
    let webglLoad: AbortController | undefined
    const observeDisposal = (operation: RendererTerminalCleanupContext['operation'], dispose: () => void): void => {
      let start: number | undefined, context: Omit<RendererTerminalCleanupContext, 'outcome'> | undefined
      try {
        start = rendererPerformance.start()
        context = { ...performanceOwner, regionId: linkOriginRef.current?.regionId ?? null, operation }
      } catch { console.warn('[terminal] Cleanup timing observation unavailable') }
      let outcome: RendererTerminalCleanupContext['outcome'] = 'threw'
      try { dispose(); outcome = 'returned' }
      finally {
        if (start !== undefined && context) {
          try { rendererPerformance.terminalCleanup(start, { ...context, outcome }) }
          catch { console.warn('[terminal] Cleanup timing observation unavailable') }
        }
      }
    }
    const releaseWebgl = (): void => {
      // Fence old callbacks before independently releasing the listener and GPU owner.
      const listener = webglContextLoss, addon = webgl, releaseAccounting = releaseWebglAccounting
      webglContextLoss = null
      webgl = null
      releaseWebglAccounting = undefined
      let failure: { error: unknown } | undefined
      try { listener?.dispose() }
      catch (error) { failure = { error } }
      try {
        if (addon) {
          observeDisposal('webgl-dispose', () => addon.dispose())
          releaseAccounting?.()
        }
      } catch (error) { failure ??= { error } }
      if (failure) throw failure.error
    }
    const attachWebgl = (Addon: typeof WebglAddon): void => {
      try {
        const addon = new Addon()
        webgl = addon
        terminal.loadAddon(addon)
        webglContextLoss = addon.onContextLoss(() => {
          if (webgl !== addon) return
          incidents?.capture('terminal-context-lost', 'context-lost')
          releaseWebgl()
        })
        releaseWebglAccounting = resourceOwners.acquireAddon('webgl')
      } catch (error) {
        releaseWebgl()
        console.warn('[terminal] WebGL unavailable; xterm DOM renderer remains active', error)
      }
    }
    const cancelWebglLoad = (): void => {
      webglLoad?.abort()
      webglLoad = undefined
    }
    // The original parser and Attachment stay usable while only the display addon loads.
    const synchronizeWebglVisibility = (shown: boolean): void => {
      incidents?.mark('visibility')
      if (!shown) {
        cancelWebglLoad()
        releaseWebgl()
        return
      }
      if (webgl || webglLoad || webglModule === null) return
      if (typeof webglModule === 'function') {
        attachWebgl(webglModule)
        return
      }
      const load = new AbortController()
      webglLoad = load
      const opening = webglModule ?? importWebglAddon()
      webglModule = opening
      void observeRead(opening, load.signal).then(Addon => {
        if (load.signal.aborted) return
        webglLoad = undefined
        if (Addon) attachWebgl(Addon)
      }).catch(error => {
        if (!load.signal.aborted) console.warn('[terminal] WebGL activation failed', error)
      })
    }
    webglVisibilityRef.current = synchronizeWebglVisibility
    synchronizeWebglVisibility(visibleRef.current)

    let disposed = false, sessionRefreshRevision = 0
    const observationLifetime = new AbortController()
    let observedOutput = false
    let attachmentId: string | null = null
    let initialRecovery: TerminalInitialObservationRecovery | undefined
    let initialFailureOccurrence: string | null = null
    let revealed = false
    let attachDeadlineOccurrence: string | null = null
    let readyForLiveOutput = false
    let readySinceAt: number | null = null
    let replayingContinuation = true
    let historicalOutputDepth = 0
    let reportedUnclassifiedReplies = false
    // The reply profile is immutable for this Run. Missing marks on a later
    // event cannot grant the view permission to handle OSC 52 locally.
    let nativeClipboardOnly = false
    let continuationKnown = false
    const acceptsCurrentInput = (): boolean =>
      !readOnlyRef.current && terminalAcceptsInput({
        canControlRun: canControlRunRef.current,
        acceptsInput: acceptsInputRef.current
      })
    const interaction = createTerminalInteractionObservation({
      host: terminalRoot,
      readContext: () => ({ visible: visibleRef.current, liveReady: readyForLiveOutput,
        acceptsInput: acceptsCurrentInput(), readOnly: readOnlyRef.current,
        buffer: terminal.buffer.active.type, mouseTrackingMode: terminal.modes.mouseTrackingMode }),
      readSource: () => ({ ...performanceOwner, regionId: linkOriginRef.current?.regionId ?? null }),
      slow: (detail, duration, occurrenceMonoMs, source) => rendererPerformance.terminalInteraction(detail, duration, occurrenceMonoMs, source)
    })
    const readObservation = (): AgentMuxTerminalViewObservation | undefined => {
      if (disposed || terminalRef.current !== terminal) return undefined
      const buffer = terminal.buffer.active
      return {
        runId: session.control.run.runId,
        sampledAt: Date.now(),
        visible: visibleRef.current,
        readOnly: readOnlyRef.current,
        liveReady: readyForLiveOutput,
        acceptsInput: acceptsCurrentInput(),
        viewGrid: { cols: terminal.cols, rows: terminal.rows },
        buffer: { type: buffer.type, baseY: buffer.baseY, viewportY: buffer.viewportY, length: buffer.length },
        mouseTrackingMode: terminal.modes.mouseTrackingMode
      }
    }
    observationReaderRef.current = readObservation
    const switchIdentity = tabSwitchIdentity(session)
    const readSwitch: TabSwitchReader = () => disposed || terminalRef.current !== terminal ? null : ({
      ...switchIdentity, readySinceAt,
      visible: visibleRef.current && terminalRoot.isConnected && !terminalRoot.closest('[hidden], [inert]'),
      revealed, liveReady: readyForLiveOutput, acceptsInput: acceptsCurrentInput(), readOnly: readOnlyRef.current,
      replaying: replayingContinuation
    })
    // The initial layout effect registered an empty reader. Publish visibility before awaiting attachment.
    switchReaderRef.current = readSwitch
    if (switchTarget) tabSwitchObservation.observe(switchTarget)
    const currentInputElement = () =>
      !disposed && terminalRef.current === terminal && visibleRef.current &&
      Boolean(terminal.element?.isConnected && !terminal.element.closest('[hidden], [inert]'))
    const inputGeometry: TerminalInputGeometry = {
      readOverlapTop(popup) {
        if (!currentInputElement()) return undefined
        const cursor = terminal.textarea?.getBoundingClientRect()
        let overlapTop = cursor && cursor.width > 0 && cursor.height > 0 && popup.left < cursor.right && popup.right > cursor.left && popup.top < cursor.bottom && popup.bottom > cursor.top ? cursor.top : undefined
        const screen = terminal.element!.querySelector<HTMLElement>('.xterm-screen')?.getBoundingClientRect()
        const buffer = terminal.buffer.active, lineIndex = buffer.baseY + buffer.cursorY
        const row = lineIndex - buffer.viewportY
        if (!screen || screen.width <= 0 || screen.height <= 0 || terminal.rows <= 0) return overlapTop
        const rowHeight = screen.height / terminal.rows
        // Protect the actual current input and occupied bottom status rows.
        // This is text geometry, not a Provider-specific footer interpretation.
        const protectedRows = new Set([Math.max(0, terminal.rows - 2), terminal.rows - 1])
        if (row >= 0 && row < terminal.rows) protectedRows.add(row)
        for (const protectedRow of protectedRows) {
          const rowRect = new DOMRect(screen.left, screen.top + protectedRow * rowHeight, screen.width, rowHeight)
          const currentLine = { viewportY: buffer.viewportY + protectedRow, getLine: (line: number) => buffer.getLine(line), getNullCell: () => buffer.getNullCell() }
          if (terminalLinkReadoutOverlapsText(currentLine, terminal.cols, 1, rowRect, popup)) {
            overlapTop = overlapTop === undefined ? rowRect.top : Math.min(overlapTop, rowRect.top)
          }
        }
        return overlapTop
      },
      subscribe(onChange) {
        if (!currentInputElement()) return () => {}
        const changed = () => { if (currentInputElement()) onChange() }
        const helperObserver = new MutationObserver(changed)
        const helper = terminal.textarea
        if (helper) {
          helperObserver.observe(helper, { attributes: true, attributeFilter: ['style'] })
          // The preedit can change the helper's used width without mutating its inline style.
          helper.addEventListener('compositionupdate', changed)
        }
        const events = [terminal.onRender(changed), terminal.onCursorMove(changed), terminal.onScroll(changed)]
        const releaseListeners = resourceOwners.acquireListeners(events.length + (helper ? 1 : 0))
        return () => {
          helper?.removeEventListener('compositionupdate', changed)
          helperObserver.disconnect()
          for (const event of events) event.dispose()
          releaseListeners()
        }
      }
    }
    inputGeometryRef.current = inputGeometry
    let cursor = 0
    let parserAppliedBytes: number | undefined
    let historyMarker: IMarker | undefined
    let pendingLiveRepair: {
      through: number
      beforeLine: number | undefined
      reading?: NonNullable<ReturnType<typeof captureTerminalReading>> & { markerLine: number | undefined; release: () => void }
    } | null = null
    const finishLiveRepair = () => {
      pendingLiveRepair?.reading?.release()
      pendingLiveRepair = null
    }
    // The first repair can itself fail after resetting xterm. Its temporary
    // canvas must never supersede the reading that belonged to this write.
    const retainRepairReading = (pending: NonNullable<typeof pendingLiveRepair>) => {
      if (pending.reading) return pending.reading
      const reading = captureTerminalReading(terminal)
      if (!reading) return
      const release = () => {
        stop()
        delete pending.reading
      }
      const stop = observeTerminalReadingIntent(root, release)
      pending.reading = { ...reading, markerLine: historyMarker?.isDisposed ? undefined : historyMarker?.line, release }
      return pending.reading
    }
    let readingCutKnown = false
    // null is a confirmed empty preference. An unreadable preference must still
    // allow a later explicit return to the live tail to clear the old line.
    let savedReading: TerminalRegionReadingRecord | null | undefined = null
    let readingSeedId: string | undefined
    let readingUnconfirmed = false
    let newReadingIntent: 'interacted' | 'moved' | undefined
    function confirmReadingChoice(): void {
      newReadingIntent = 'moved'
      stopReadingIntent?.()
      if (readingUnconfirmed) {
        readingUnconfirmed = false
        setReadingPositionUnavailable(false)
      }
    }
    const stopReadingIntent = readingRegionId
      ? observeTerminalReadingChoice(root, terminal, choice => {
        newReadingIntent = 'interacted'
        if (choice !== 'moved') return
        const buffer = terminal.buffer.active
        // Without a seed only returning to the tail can replace the old cut.
        if (readingSeedId || buffer.viewportY >= buffer.baseY) confirmReadingChoice()
      })
      : undefined
    // A command can precede the first replay or arrive mid-repair, without a DOM gesture.
    followLatestRef.current = () => {
      pendingLiveRepair?.reading?.release()
      confirmReadingChoice()
      releaseViewportMemoryMarker()
      viewportMemoryRef.current = { kind: 'latest' }
      applyTerminalViewport(terminal, viewportMemoryRef.current)
    }
    consumeCaretFocus()
    const readingSource = { hostId: session.control.hostId, sessionId: session.id,
      runId: session.control.run.runId, runtimeId: readingRuntimeId }
    const readingRegion = (): string | undefined => {
      if (!readingRegionId) return
      const tabId = readingTabId.current
      const { tabs } = useAppStore.getState()
      // Promotion changes the Tab before the old xterm retires. Follow the Region's original binding.
      const surface = (tabId ? tabs[tabId]?.regions[readingRegionId] : undefined)
        ?? findWorkbenchRegion(tabs, readingRegionId)?.surface
      if (surface?.kind === session.kind && surface.sessionId === readingSessionId) return readingRegionId
    }
    let resizeRevision = 0
    let liveGapRedrawPending = false
    let gapIncidentActive = false
    let historyReadIncidentActive = false
    let continuationObservation: { type: AgentMuxRunAttachment['terminal']['type']; reason?: TerminalContinuationAbsence['reason'] } | null = null
    let recordedContinuationAbsence: TerminalContinuationAbsence | null = null
    let historyPolicyPending = false
    const delivery = new TerminalLiveDelivery()
    const liveOutputQueue = delivery.queue
    let repairEffects: Array<() => void> | undefined
    let liveDrain: Promise<void> | null = null
    let liveWrite: Promise<void> | undefined
    let liveDrainBoundary: { throughByte: number; resizeRevision: number } | 'refresh-merge' | null = null
    const pending: TerminalLiveChange[] = []
    let pendingBytes = 0
    let latestObservedOutputBytes = session.latestOutputBytes
    const incidentDispatcher = clientIncidentDispatcher()
    incidents = createClientIncidentRecorder({
      hostId: session.control.hostId, agentSessionId: session.kind === 'agent' ? session.id : null,
      runId: session.control.run.runId, regionId: () => linkOriginRef.current?.regionId ?? null,
      send: report => incidentDispatcher.send(report), reporter: incidentDispatcher.inspect,
      read: includeGeometry => {
        const buffer = terminal.buffer.active
        return {
          attachmentId, latestOutputBytes: latestObservedOutputBytes, cursorBytes: cursor,
          ...(parserAppliedBytes === undefined ? {} : { parserAppliedBytes }),
          pendingBytes, pendingBatches: pending.length,
          liveQueueBytes: liveOutputQueue.byteLength, liveQueueItems: liveOutputQueue.length,
          cols: terminal.cols, rows: terminal.rows, baseY: buffer.baseY, viewportY: buffer.viewportY,
          bufferLength: buffer.length, bufferType: buffer.type, resizeRevision, renderCallbacks, writeCompletions,
          visible: visibleRef.current, revealed, liveReady: readyForLiveOutput, replaying: replayingContinuation,
          readOnly: readOnlyRef.current, canControl: canControlRunRef.current, disposed,
          attachmentState: attachmentId ? 'attached' : 'attaching',
          processState: processStateRef.current === 'running' || processStateRef.current === 'exited' ? processStateRef.current : 'unknown',
          renderer: webgl ? 'webgl' : 'dom',
          ...(continuationObservation ? { continuationType: continuationObservation.type,
            ...('reason' in continuationObservation ? { continuationReason: continuationObservation.reason } : {}) } : {}),
          ...(includeGeometry ? { clientWidth: root.clientWidth, clientHeight: root.clientHeight } : {})
        }
      }
    })
    // Count callbacks only; no buffer, geometry or archive work is scheduled per frame.
    const incidentRender = terminal.onRender(() => { renderCallbacks++ })
    const releasePerformance = rendererPerformance.registerTerminal(() => ({
      ...performanceOwner, regionId: linkOriginRef.current?.regionId ?? null,
      writes: { live: { ...writes.live, callbackWall: { ...writes.live.callbackWall } },
        history: { ...writes.history, callbackWall: { ...writes.history.callbackWall } },
        checkpoint: { ...writes.checkpoint, callbackWall: { ...writes.checkpoint.callbackWall } } }, renderCallbacks,
      visible: visibleRef.current, visibleSinceAt: visibleSinceRef.current, readySinceAt,
      revealed, liveReady: readyForLiveOutput, acceptsInput: acceptsCurrentInput(), replaying: replayingContinuation,
      liveDelivery: delivery.snapshot(),
      inFlightWrites: linkPreviewWrites, queuedItems: liveOutputQueue.length, queuedBytes: liveOutputQueue.byteLength, pendingItems: pending.length, pendingBytes,
      cols: terminal.cols, rows: terminal.rows, normalLines: terminal.buffer.normal.length, alternateLines: terminal.buffer.alternate.length,
      interaction: interaction.snapshot()
    }))
    let droppedPendingThrough = 0
    let droppedPendingResize: AgentMuxTerminalResize | null = null
    let renderReady: { dispose(): void } | null = null
    let historicalSelection: ReturnType<typeof trackTerminalReadingSelection>
    const preserveResizeReading = (resize: () => void): void => {
      clearLinkPreview()
      const selected = terminal.getSelectionSnapshot()
      const protectCells = terminal.isSelectionProtected
      const cols = terminal.cols
      const minimumLength = selected?.minimumEnd ? (selected.minimumEnd.y - selected.anchor.y) * cols + selected.minimumEnd.x - selected.anchor.x : 0
      const rows = terminal.rows
      const buffer = terminal.buffer.active
      const cursorY = buffer.cursorY
      const reading = rememberTerminalViewport(buffer.viewportY, buffer.baseY)
      const markers: IMarker[] = []
      const markLine = (line: number): IMarker | undefined => {
        const marker = buffer.type === 'normal' ? terminal.registerMarker(line - buffer.baseY - buffer.cursorY) : undefined
        if (marker) markers.push(marker)
        return marker
      }
      // Reflow can delete a continuation row and its marker. Anchor each original
      // cell offset at the retained wrapped group's first row instead.
      const wrappedRowCells = (line: number, width: number): number => {
        const next = buffer.getLine(line + 1)
        const last = buffer.getLine(line)?.getCell(width - 1)
        const widePadding = next?.isWrapped && last?.getCode() === 0 && last.getWidth() === 1 && next.getCell(0)?.getWidth() === 2
        return widePadding ? width - 1 : width
      }
      const meaningfulRowCells = (line: number, width: number): number => {
        const row = buffer.getLine(line)
        for (let x = width - 1; x >= 0; x -= 1) {
          const cell = row?.getCell(x)
          if (cell && cell.getCode() !== 0) return x + cell.getWidth()
        }
        return 0
      }
      const captureCell = (x: number, y: number) => {
        const marker = markLine(y)
        let first = y
        let offset = Math.min(x, wrappedRowCells(y, cols))
        while (first > 0 && buffer.getLine(first)?.isWrapped) {
          offset += wrappedRowCells(first - 1, cols)
          first -= 1
        }
        const cursorLine = buffer.baseY + buffer.cursorY
        let last = y
        while (buffer.getLine(last + 1)?.isWrapped) last += 1
        const cursorGroup = terminal.options.reflowCursorLine !== true && first <= cursorLine && last >= cursorLine
        let tailOffset = meaningfulRowCells(last, cols) - Math.min(x, wrappedRowCells(y, cols))
        for (let line = y; line < last; line += 1) tailOffset += wrappedRowCells(line, cols)
        // A following hard row survives prefix trimming of this wrapped group. Only
        // cell distances are retained, including written spaces and wide-cell widths.
        const nextMarker = last + 1 < buffer.length ? markLine(last + 1) : undefined
        return { x, y, marker, offset, cursorGroup, tailOffset, nextMarker, groupMarker: first === y ? marker : markLine(first) }
      }
      const resolveCell = (anchor: ReturnType<typeof captureCell>): { x: number; y: number } | null => {
        // Alternate rows do not reflow. During this synchronous resize, the public
        // cursor delta records any top trim rather than treating absent markers as loss.
        if (buffer.type === 'alternate') {
          const y = anchor.y + buffer.cursorY - cursorY
          return y >= 0 && y < buffer.length ? { x: Math.min(anchor.x, Math.max(terminal.cols, buffer.getLine(y)?.length ?? 0)), y } : null
        }
        if (terminal.cols === cols || anchor.cursorGroup) {
          const y = anchor.marker?.line ?? anchor.y
          const row = buffer.getLine(y)
          // A non-reflowing cursor row may have discarded cells when narrowed.
          // Missing source cells are not coordinates to submit to native restore.
          return anchor.marker?.isDisposed || !row || anchor.x > row.length ? null : { x: anchor.x, y }
        }
        if (!anchor.groupMarker || anchor.groupMarker.isDisposed) {
          if (!anchor.nextMarker || anchor.nextMarker.isDisposed) return null
          let y = anchor.nextMarker.line - 1
          if (y < 0 || !buffer.getLine(y)) return null
          let offset = anchor.tailOffset
          let cells = meaningfulRowCells(y, terminal.cols)
          while (offset > cells && buffer.getLine(y)?.isWrapped && y > 0) {
            offset -= cells
            y -= 1
            cells = wrappedRowCells(y, terminal.cols)
          }
          return offset <= cells ? { x: Math.min(cells - offset, terminal.cols), y } : null
        }
        let y = anchor.groupMarker.line
        let offset = anchor.offset
        while (offset > 0 && buffer.getLine(y + 1)?.isWrapped) {
          const cells = wrappedRowCells(y, terminal.cols)
          if (offset < cells) break
          offset -= cells
          y += 1
        }
        return { x: Math.min(offset, terminal.cols), y }
      }
      const readingAnchor = reading.kind === 'line' ? captureCell(0, reading.line) : undefined
      const retained = viewportMemoryMarkerRef.current
      const tracking = retained?.terminal === terminal && retained.buffer === buffer
      const sameLine = tracking && retained.marker.line === buffer.viewportY && !retained.marker.isDisposed
      const reflowHistory = historicalSelection?.isRetained()
      // Native column selection keeps physical columns, even outside a narrower
      // grid. Only row provenance moves; the original mode and direction survive.
      const selectionCell = (point: { x: number; y: number }) => captureCell(selected?.mode === 'column' ? 0 : point.x, point.y)
      const selectionAnchor = selected ? selectionCell(selected.anchor) : undefined
      const selectionActive = selected?.active ? selectionCell(selected.active) : undefined
      const minimumReflows = buffer.type === 'normal' && !selectionAnchor?.cursorGroup
      const selectionMinimum = selected?.minimumEnd && minimumReflows ? selectionCell(selected.minimumEnd) : undefined
      try {
        resize()
        if (selected && selectionAnchor && terminal.buffer.active === buffer) {
          // Normal ranges retain their surviving suffix and direction. Native column
          // trimming clips only its raw start; an evicted raw end remains cleared.
          const resolveSelection = (cell: ReturnType<typeof captureCell>, originalX = cell.x) => {
            const point = resolveCell(cell)
            if (point) return selected.mode === 'column' ? { ...point, x: originalX } : point
            if (reflowHistory) return null
            return cell.marker?.isDisposed && (selected.mode !== 'column' || cell === selectionAnchor) ? { x: 0, y: 0 } : null
          }
          const anchor = resolveSelection(selectionAnchor, selected.anchor.x)
          const active = selectionActive ? resolveSelection(selectionActive, selected.active!.x) : undefined
          let minimumEnd = selectionMinimum ? resolveSelection(selectionMinimum) : undefined
          if (!minimumReflows && selected.minimumEnd && anchor) {
            // An alternate or retained cursor group does not reflow. Re-encode
            // the original native minimum length instead of moving a fictitious row.
            const end = anchor.x + minimumLength
            minimumEnd = end <= terminal.cols ? { x: end, y: anchor.y } : {
              x: end % terminal.cols || terminal.cols, y: anchor.y + Math.ceil(end / terminal.cols) - 1
            }
          }
          if (anchor && active !== null && minimumEnd !== null) {
            const mapped = { ...selected, anchor,
              ...(active ? { active } : {}),
              ...(minimumEnd ? { minimumEnd } : {}) }
            if (protectCells) terminal.restoreSelection(mapped, true)
            else terminal.restoreSelection(mapped)
            if (reflowHistory) {
              historicalSelection?.dispose()
              historicalSelection = trackTerminalReadingSelection(terminal)
            }
          }
        }
        if ((terminal.cols !== cols || terminal.rows !== rows) &&
          terminal.buffer.active === buffer && buffer.type === 'normal') {
          const resolved = readingAnchor && resolveCell(readingAnchor)
          const anchored = reading.kind === 'line' && readingAnchor
            ? { kind: 'line' as const, line: Math.max(0, resolved?.y ?? (readingAnchor.marker?.isDisposed ? 0 : reading.line)) }
            : reading
          applyTerminalViewport(terminal, anchored)
          viewportMemoryRef.current = anchored
          // Carry only the original cell through a replay resize. A retired
          // marker remains evidence of loss even after another grid change.
          if (tracking && !readyForLiveOutput) {
            if (sameLine && resolved) rememberViewport(terminal)
            else retained.marker.dispose()
          } else releaseViewportMemoryMarker(terminal)
        }
      } finally {
        for (const marker of markers) marker.dispose()
      }
    }
    let nextViewportFrame = 0
    const viewportFrames = new Map<number, { window: Window; id: number }>()
    const viewport = new TerminalViewportSynchronizer({
      proposeGrid: () => fit.proposeDimensions() ?? null,
      fit: () => preserveResizeReading(() => fit.fit()),
      applyOwnerGrid: ({ cols, rows }) => preserveResizeReading(() => terminal.resize(cols, rows)),
      readGrid: () => ({ cols: terminal.cols, rows: terminal.rows }),
      resize: async ({ cols, rows }) => {
        // 进程已死时不向 PTY 发 resize（effect 不再随 processState 重挂，
        // ResizeObserver 仍可能在 exit 后触发）。返回 false 而不是静默 resolve：
        // 这次几何没到 PTY，synchronizer 不许把它记成 PTY 的当前尺寸，否则恢复运行后
        // 同一几何被相同-key 短路吞掉，网格永久停在退出前（见 viewport-sync 的 resize 合同）。
        if (!canControlRunRef.current || attachmentId === null) return false
        const applied = await sessions.resize(attachmentId, cols, rows)
        if (!applied) return false
        return { cols: applied.cols, rows: applied.rows }
      },
      requestFrame: (callback) => {
        const ownerWindow = root.ownerDocument.defaultView!
        const token = ++nextViewportFrame
        const id = ownerWindow.requestAnimationFrame(at => { viewportFrames.delete(token); callback(at) })
        viewportFrames.set(token, { window: ownerWindow, id })
        return token
      },
      cancelFrame: (token) => {
        const frame = viewportFrames.get(token)
        if (frame) { frame.window.cancelAnimationFrame(frame.id); viewportFrames.delete(token) }
      },
      // 容器 CSS 像素：仅当像素真的变化时才 fit，滤掉 WebGL/DOM cell-metric 抖动
      // 造成的一列 grid 摆动（否则 reflow→弹回会把 Codex 等 TUI 画花，见 viewport-sync）。
      measureViewport: () => {
        const rect = root.getBoundingClientRect()
        return { width: rect.width, height: rect.height }
      },
      onResizeError: (error) => {
        if (!disposed) setViewportSyncFailed(true)
        console.warn('[terminal] failed to synchronize PTY viewport', error)
      },
      onResizeSuccess: () => {
        if (disposed) return
        setViewportSyncFailed(false)
        // A settled Region grid is a real current-screen confirmation. Clear a stale replay/redraw
        // prompt after zoom, split, or font changes even when the retained history remains truncated.
        setReplayGap(false)
      }
    })
    viewport.beginReplay()
    viewport.setInteractiveResize(interactiveResizeRef.current)
    viewport.setVisible(visibleRef.current)
    viewportRef.current = viewport
    renderReady = terminal.onRender(() => {
      renderReady?.dispose()
      renderReady = null
      viewport.observeViewport()
    })

    const observeOutput = (): void => {
      if (disposed || observedOutput) return
      observedOutput = true
      setHasOutput(true)
    }

    const writeOutput = async (data: Uint8Array, cause: 'live' | 'history'): Promise<void> => {
      if (disposed) return
      await writeTerminal(data, cause)
      if (!disposed) refreshHistoryBoundary(terminal)
    }
    const guardLiveReplies = (profile: AgentMuxTerminalReplyProfile | undefined, through: number) => {
      if (profile && !reportedUnclassifiedReplies) {
        reportedUnclassifiedReplies = true
        setUnclassifiedReplyThrough(through)
      }
      return profile ? oscHandlers.guardUnclassifiedTerminalReplies(profile) : undefined
    }
    const writeHistoricalOutput = async (data: Uint8Array): Promise<void> => {
      historicalOutputDepth++
      try {
        await writeOutput(data, 'history')
      } finally {
        historicalOutputDepth--
      }
    }
    let missed: TerminalHistoryRead | null = null
    const publishHistory = (next: TerminalHistoryRead | null) => {
      missed = next
      setHistoryRead(next ? { scope: noticeScope, read: next } : null)
    }
    const recordMissedHistory = (throughByte: number): void => {
      // One range per mounted Run. Further omissions extend the original unresolved interval.
      const unresolved = missed && (missed.page?.end ?? missed.firstAvailableByte ?? missed.afterByte) < missed.throughByte
      publishHistory(missed && unresolved
        ? { ...missed, pending: false, throughByte: Math.max(throughByte, missed.throughByte) }
        : { afterByte: cursor, throughByte })
    }
    historyAction.current = async action => {
      let range = missed
      if (!range || range.pending || disposed || attachmentId === null) return
      if (action === 'close') {
        // A newer omission can extend the range before React replaces the previous Close button.
        if (range.page?.end === range.throughByte) publishHistory(null)
        return
      }
      const lease = attachmentId
      const pendingRead = { ...range, pending: true }
      publishHistory(pendingRead)
      try {
        while (true) {
          const after = range.page?.end ?? range.firstAvailableByte ?? range.afterByte
          const receipt = await observeRead(boundedTerminalHistoryRead(
            sessions.replay(lease, after, Math.min(range.throughByte, after + TERMINAL_REPLAY_BATCH_BYTES))), observationLifetime.signal)
          if (disposed || missed !== pendingRead) return
          if (lease !== attachmentId) {
            publishHistory({ ...range, failure: 'The connection changed. Retry on this terminal.' })
            return
          }
          const result = terminalHistoryPage(range, receipt, session.control.run.runId)
          if (result.firstAvailableByte !== undefined) setRuntimeHistoryGap(true)
          // A retention boundary contains no bytes. Read the surviving portion separately.
          if (result.firstAvailableByte !== undefined && result.firstAvailableByte > after &&
            result.firstAvailableByte < result.throughByte && !result.page && !result.failure) {
            range = result
            continue
          }
          if (result.page?.end === result.throughByte) historyReadIncidentActive = false
          publishHistory(result)
          return
        }
      } catch (error) {
        if (!disposed && missed === pendingRead) publishHistory({ ...range, failure: presentError(error) })
      }
    }
    // One wait per reader. Reveal releases the pending batch immediately. On
    // hide, move a queued foreground turn behind the other background readers.
    let workVisibility: AbortController | undefined
    const yieldTerminalWork = async (hidden: 'hidden-live' | 'hidden-replay' = 'hidden-live') => {
      let turn: AbortSignal
      do {
        turn = (workVisibility ??= new AbortController()).signal
        await yieldTerminalTask(turn, visibleRef.current ? 'visible' : hidden)
      } while (turn.aborted && !disposed && !visibleRef.current)
    }
    const yieldReplay = () => yieldTerminalWork('hidden-replay')

    const recordOutputGap = () => {
      // The delivery cursor may cross unseen bytes, including a buffer switch.
      continuationKnown = readingCutKnown = false
      if (!gapIncidentActive) incidents?.capture('terminal-output-gap', 'output-gap')
      gapIncidentActive = true
    }
    const cancelSequenceAcrossGap = () => {
      recordOutputGap()
      liveGapRedrawPending = true
      // VT CAN keeps a partial sequence from consuming or acting on later live bytes.
      return writeHistoricalOutput(Uint8Array.of(0x18))
    }

    const backfillRetainedOutput = async (throughByte: number): Promise<void> => {
      const lease = attachmentId
      if (lease === null || disposed) return
      let firstAvailableByte: number | undefined
      const read = async (afterByte: number) => {
        try {
          const page = await observeRead(boundedTerminalHistoryRead(sessions.replay(lease, afterByte, throughByte)), observationLifetime.signal)
          firstAvailableByte = page.gap?.firstAvailableByte
          return page
        } finally {
          // Reads may settle together. Even empty or failed reads can lead
          // directly to a parser write (cancel a split sequence, then go live).
          if (!disposed && !visibleRef.current) await yieldReplay()
        }
      }
      try {
        // A short page can end before the queued resize or live byte boundary.
        while (cursor < throughByte) {
          const recovered = await recoverTerminalRetainedOutput({
            cursor, throughByte, signal: observationLifetime.signal, read, yieldWork: yieldReplay, write: writeHistoricalOutput
          })
          if (disposed) return
          if (recovered.cursor > cursor) parserAppliedBytes = cursor = recovered.cursor
          else if (recovered.incomplete) {
            recordMissedHistory(throughByte)
            return
          }
          if (recovered.gap) {
            recordOutputGap()
            setRuntimeHistoryGap(true)
            setReplayGap(true)
            liveGapRedrawPending = true
            if (firstAvailableByte === undefined || firstAvailableByte <= cursor || firstAvailableByte >= throughByte) break
            skipUnparsedOutput(firstAvailableByte)
            await cancelSequenceAcrossGap()
            if (disposed) return
          }
        }
        historyReadIncidentActive = false
      } catch (error) {
        if (disposed && error === observationLifetime.signal.reason) return
        // Keep live/input available. A failed read says nothing about Runtime eviction, and a
        // later cursor cannot prove that this earlier missing range was ever reconstructed.
        if (!disposed) {
          if (!historyReadIncidentActive) incidents?.capture('terminal-replay-failed', 'replay-failed', error)
          historyReadIncidentActive = true
          recordMissedHistory(throughByte)
        }
        console.warn('[terminal] retained history recovery failed', error)
      }
    }

    // An unavailable observation can leave the exact live cursor intact.
    // Only bytes skipped without parsing invalidate a partial host command.
    const skipUnparsedOutput = (throughByte: number): void => {
      if (throughByte > cursor) {
        oscHandlers.breakContinuity()
        cursor = throughByte
      }
    }

    // Initial attach and reconnect consume the same authoritative ordering. Synthetic bytes
    // bypass original-output inspectors, while input readiness keeps its existing live owner.
    const applyContinuation = async (snapshot: Parameters<typeof terminalContinuationSteps>[0], preserve = false,
      restoreAtCut?: () => boolean): Promise<boolean> => {
      latestObservedOutputBytes = Math.max(latestObservedOutputBytes, snapshot.run.latestOutputBytes)
      continuationObservation = { type: snapshot.terminal.type,
        ...('reason' in snapshot.terminal ? { reason: snapshot.terminal.reason } : {}) }
      incidents?.mark('replay-started')
      // Exhaust the same ordering iterator before changing the canvas. Steps hold byte views,
      // not copied payload; an invalid tail or revision cannot leave a partially restored seed.
      const steps = [...batchTerminalReplay(terminalContinuationSteps(snapshot))]
      const historyPolicy = snapshot.terminal.type === 'basic-vt' ? terminalCheckpointHistoryPolicy(snapshot.terminal.checkpoint) : null
      // A rejected xterm write may already have changed both the grid and the VT
      // parser. Only a validated seed and continuous original tail can undo it.
      const pending = preserve ? pendingLiveRepair : null
      if (historyPolicy?.status === 'unavailable') setHistoryPolicyFailure(historyPolicy.message)
      const cut = pending && terminalRepairCut(snapshot.terminal, historyPolicy?.status === 'observed',
        snapshot.run.latestOutputBytes, pending.through, cursor, resizeRevision)
      if (cut === 'wait') {
        if (snapshot.terminal.type === 'unknown' || snapshot.terminal.type === 'unavailable') setContinuationAbsence(snapshot.terminal)
        return false
      }
      if (cut === 'gap') {
        // Cancel a partial escape before resuming live output across a real loss.
        await writeHistoricalOutput(Uint8Array.of(0x18))
        if (disposed) return false
        acceptUncontinuedSnapshot(snapshot, snapshot.terminal.type === 'unavailable' ? snapshot.terminal :
          { type: 'unavailable', reason: 'source_gap' })
        finishLiveRepair()
        return false
      }
      const repair = pending && { pending, before: cursor, resizeRevision, parserAppliedBytes, readingSeedId,
        spans: planTerminalRepair(liveOutputQueue, pending.through, snapshot.run.latestOutputBytes),
        effects: [] as Array<() => void>,
        reading: retainRepairReading(pending) }
      if (repair) preserve = false
      if ((!preserve || !continuationKnown) && historyPolicy?.status === 'unavailable') {
        // This is a consumer observation failure, not a source Gap or loss of the healthy Run.
        historyPolicyPending = true
        skipUnparsedOutput(snapshot.run.latestOutputBytes)
        resizeRevision = snapshot.resizeRevision
        return false
      }
      if (historyPolicyPending) preserve = false
      if (preserve && (!continuationKnown || snapshot.terminal.type !== 'basic-vt' ||
        snapshot.terminal.checkpoint.throughByte > cursor || steps.some(step => step.type === 'resized' &&
          step.resizeRevision > resizeRevision && step.throughByte < cursor))) {
        // A later seed cannot fill the missing interval without replacing this Region's history.
        // Keep its canvas and disclose the continuation gap; the new live stream starts at its real cut.
        acceptUncontinuedSnapshot(snapshot, snapshot.terminal.type === 'unknown' || snapshot.terminal.type === 'unavailable'
          ? snapshot.terminal : { type: 'unavailable', reason: 'source_gap' })
        return false
      }
      replayingContinuation = true
      if (!preserve) readingCutKnown = false
      let gridMatches = true
      const hydrate = (chunks: readonly TerminalReplayChunk[], cause: 'live' | 'history' = 'history') =>
        hydrateTerminalReplay(chunks, data => writeOutput(data, cause),
          cause === 'history' ? yieldReplay : yieldTerminalWork, observationLifetime.signal)
      let stopRepairReading: (() => void) | undefined
      const inspectHistoricalSelection = () => {
        if (!historicalSelection) return
        if (repair ? repair.reading === repair.pending.reading : !newReadingIntent) {
          if (gridMatches && historicalSelection.isRetained()) return
          terminal.clearSelection()
        }
        historicalSelection.dispose()
        historicalSelection = undefined
      }
      try {
        // Admit the first hidden batch through the same queue even when the
        // checkpoint is unavailable or the existing canvas only needs a suffix.
        if (!visibleRef.current && steps.length && (!preserve ||
          snapshot.run.latestOutputBytes > cursor || snapshot.resizeRevision > resizeRevision)) await yieldReplay()
        let geometrySteps = 0
        for (let index = 0; index < steps.length; index += 1) {
          const step = steps[index]!
          if (disposed) return false
          if (step.type === 'restore') {
            if (preserve) continue
            const checkpoint = step.checkpoint
            if (historyPolicy?.status !== 'observed') return false
            oscHandlers.breakContinuity()
            parserAppliedBytes = undefined
            gridMatches = await applyTerminalCheckpoint(terminal, checkpoint, step.restoreBytes, {
              scrollbackRows: historyPolicy.scrollbackRows,
              resize: size => viewport.acceptOwnerSize(size),
              write: bytes => restoreTerminalCheckpoint(bytes, data => writeTerminal(data, 'checkpoint'), yieldReplay, observationLifetime.signal),
              isCancelled: () => disposed
            })
            if (disposed) return false
            cursor = step.checkpoint.throughByte
            if (gridMatches && unicodeMatches) parserAppliedBytes = cursor
            resizeRevision = step.checkpoint.resizeRevision
            readingSeedId = step.checkpoint.readPosition?.seedId
          } else if (step.type === 'read-position') {
            if (!preserve && gridMatches && unicodeMatches && restoreAtCut?.()) {
              if (index < steps.length - 1) historicalSelection = trackTerminalReadingSelection(terminal)
            }
          } else if (step.type === 'resized') {
            if (preserve && step.resizeRevision <= resizeRevision) continue
            viewport.acceptOwnerSize(step.size)
            gridMatches &&= terminalGridMatches(terminal, step.size)
            resizeRevision = step.resizeRevision
            // Metadata can reflow long history too. It gets the same host-task opportunity as bytes.
            if (++geometrySteps >= TERMINAL_REPLAY_RESIZES_PER_TASK) {
              geometrySteps = 0
              await yieldReplay()
            }
          } else {
            geometrySteps = 0
            if (repair && cursor <= repair.before && step.chunks.at(-1)!.endByte > repair.before) {
              // Restore at the old byte and geometry cut. Subsequent scroll, trim
              // and screen switches then act on the original xterm selection.
              if (cursor < repair.before) {
                const prior = composeTerminalLiveOutputWrite(step.chunks, cursor, repair.before)
                await hydrate([{ dataBytes: prior.dataBytes, endByte: prior.cursor }])
                if (disposed) return false
                parserAppliedBytes = cursor = prior.cursor
              }
              if (repair.reading && repair.resizeRevision === resizeRevision && gridMatches && unicodeMatches) {
                stopRepairReading = followTerminalReadingCut(terminal, repair.reading, repair.pending.beforeLine, repair.reading.markerLine, reading => {
                  if (repair.reading !== repair.pending.reading || disposed) return
                  releaseViewportMemoryMarker()
                  viewportMemoryRef.current = reading.viewport
                  restoreRememberedViewport(terminal)
                  rememberViewport(terminal)
                  if (reading.selection) {
                    terminal.restoreSelection(reading.selection)
                    const range = terminal.getSelectionPosition()
                    if (range && range.end.y < terminal.buffer.active.baseY) historicalSelection = trackTerminalReadingSelection(terminal)
                  }
                })
              }
            }
            if (repair) {
              for (const span of repair.spans(step.chunks, cursor)) {
                const endByte = span.parts.at(-1)!.endByte
                const guard = guardLiveReplies(span.live?.unclassifiedNativeReplies, endByte)
                repairEffects = span.live ? repair.effects : undefined
                try {
                  await hydrate(span.parts, span.live ? 'live' : 'history')
                } finally {
                  repairEffects = undefined
                  guard?.dispose()
                }
                if (disposed) return false
                parserAppliedBytes = cursor = endByte
                if (cursor >= repair.pending.through) {
                  stopRepairReading?.()
                  stopRepairReading = undefined
                }
              }
            } else if (preserve) {
              const composed = composeTerminalLiveOutputWrite(step.chunks, cursor)
              if (composed.gap) throw new Error('Refresh does not cover this Region’s displayed byte cursor.')
              if (composed.dataBytes.byteLength) {
                await hydrate([{ dataBytes: composed.dataBytes, endByte: composed.cursor }])
                if (disposed) return false
                parserAppliedBytes = composed.cursor
              }
              cursor = composed.cursor
            } else {
              const applied = await hydrate(step.chunks)
              if (disposed) return false
              if (applied !== null) parserAppliedBytes = cursor = applied
            }
          }
          inspectHistoricalSelection()
        }
        resizeRevision = snapshot.resizeRevision
        const hasCheckpoint = snapshot.terminal.type === 'basic-vt'
        continuationKnown = hasCheckpoint && gridMatches && unicodeMatches
        if (hasCheckpoint) setParserIssue(!gridMatches ? 'grid' : unicodeMatches ? null : 'unicode')
        if (!preserve) readingCutKnown = continuationKnown
        if (continuationKnown) {
          historyPolicyPending = false
          if (historyPolicy?.status !== 'unavailable') setHistoryPolicyFailure(null)
          setContinuationAbsence(null)
        }
      } catch (error) {
        if (disposed && error === observationLifetime.signal.reason) return false
        throw error
      } finally {
        if (repair && !continuationKnown) {
          // A second partial write has no settled effects. Keep the original
          // attachment cut and require a fresh seed before draining anything.
          cursor = repair.before
          parserAppliedBytes = repair.parserAppliedBytes
          resizeRevision = repair.resizeRevision
          readingSeedId = repair.readingSeedId
        }
        stopRepairReading?.()
        historicalSelection?.dispose()
        historicalSelection = undefined
        replayingContinuation = !readyForLiveOutput
      }
      if (repair && continuationKnown) {
        // Retire the live ranges before dispatch. A failed or unknown external
        // receipt must never cause a replay to send the same action again.
        finishLiveRepair()
        for (const dispatch of repair.effects) {
          try { dispatch() } catch (error) { reportError(error) }
        }
      }
      incidents?.mark('replay-applied')
      return continuationKnown
    }

    const acceptUncontinuedSnapshot = (snapshot: { run: Pick<AgentMuxRunAttachment['run'], 'latestOutputBytes'> & Partial<Pick<AgentMuxRunAttachment['run'], 'cols' | 'rows'>>; resizeRevision: number }, absence: TerminalContinuationAbsence): void => {
      // This is the snapshot processing fence, never an ACK or proof that old bytes were read.
      skipUnparsedOutput(snapshot.run.latestOutputBytes)
      resizeRevision = snapshot.resizeRevision
      if (typeof snapshot.run.cols === 'number' && typeof snapshot.run.rows === 'number') {
        const size = { cols: snapshot.run.cols, rows: snapshot.run.rows }
        viewport.acceptOwnerSize(size)
        if (!terminalGridMatches(terminal, size)) setParserIssue('grid')
      }
      liveGapRedrawPending = false
      recordContinuationAbsence(absence)
      setContinuationAbsence({ ...absence, duringReconnect: true })
    }

    const recordContinuationAbsence = (absence: TerminalContinuationAbsence): void => {
      readingCutKnown = false
      continuationKnown = false
      continuationObservation = absence
      if (recordedContinuationAbsence?.type !== absence.type || recordedContinuationAbsence?.reason !== absence.reason) {
        incidents?.capture('terminal-continuation-unavailable', 'observation-unavailable')
        recordedContinuationAbsence = absence
      }
    }

    const liveOutputCanDrain = (): boolean => {
      if (pendingLiveRepair === null) return true
      // Only a fresh observation can resolve an unsettled parser cut.
      const first = liveOutputQueue[Symbol.iterator]().next().value
      return first !== undefined && 'snapshot' in first
    }

    const liveDrainAtBoundary = (): boolean => liveDrainBoundary === 'refresh-merge' ||
      (liveDrainBoundary !== null && cursor >= liveDrainBoundary.throughByte && resizeRevision >= liveDrainBoundary.resizeRevision)

    const yieldLiveBatch = (): Promise<void> => {
      const wait = !visibleRef.current && liveDrainBoundary === null && delivery.waitForBatch(api.waitForTerminalBatch)
      if (!wait) return yieldTerminalWork()
      // Reveal is immediate. Coincident background deadlines still share turns.
      return wait.then(() => disposed || visibleRef.current ? undefined : yieldTerminalWork())
    }

    const drainLiveOutput = async (): Promise<void> => {
      await yieldLiveBatch()
      let geometrySteps = 0
      while (!disposed && !liveDrainAtBoundary() && liveOutputQueue.length > 0 && liveOutputCanDrain()) {
        const taken = delivery.take()
        if (taken.snapshot) {
          const { snapshot } = taken.snapshot
          // A delayed snapshot may have become obsolete while an earlier merge ran.
          if (snapshot.run.latestOutputBytes < cursor || snapshot.resizeRevision < resizeRevision) continue
          incidents?.begin('attach-received')
          const recoveringWrite = pendingLiveRepair !== null
          if (snapshot.terminal.type === 'basic-vt' || recoveringWrite) {
            const previousCursor = cursor
            viewport.beginReplay()
            try {
              const continued = await applyContinuation(snapshot, true)
              if (disposed) return
              if (!continued) continue
              if (recoveringWrite) setAttachmentFailure(null)
              recordedContinuationAbsence = null
              incidents?.capture('terminal-recovered', 'observation-restored', undefined, null)
              setReplaySizeUnknown(false)
              // A continuous suffix confirms this canvas, not an older missing byte range.
              // Keep history-gap/read failures until their original recovery actually fills them.
              refreshHistoryBoundary(terminal)
            } catch (error) {
              if (!disposed) incidents?.capture('terminal-replay-failed', 'replay-failed', error)
              if (recoveringWrite) setContinuationAbsence({ type: 'unavailable', reason: 'invalid_checkpoint' })
              else {
                cursor = previousCursor
                acceptUncontinuedSnapshot(snapshot, { type: 'unavailable', reason: 'invalid_checkpoint' })
              }
              console.warn('[terminal] reconnect state could not be continued', error)
            } finally {
              viewport.endReplay(true)
            }
          } else if (snapshot.terminal.type === 'unknown' || snapshot.terminal.type === 'unavailable') {
            // A raw suffix cannot prove the missing historical geometry. Preserve the canvas
            // and healthy input; later live output starts after the actual snapshot cut.
            acceptUncontinuedSnapshot(snapshot, snapshot.terminal)
          }
          continue
        }
        if (taken.resize) {
          const resize = taken.resize
          if (resize.resizeRevision <= resizeRevision) continue
          if (resize.throughByte > cursor) await backfillRetainedOutput(resize.throughByte)
          if (disposed) return
          if (resize.throughByte > cursor) {
            // The unread suffix belongs to the old grid. Keep it available for text-only retry.
            skipUnparsedOutput(resize.throughByte)
            await cancelSequenceAcrossGap()
            if (disposed) return
          }
          if (resize.resizeRevision !== resizeRevision + 1 || resize.throughByte !== cursor) {
            // Original byte backfill cannot reconstruct a lost resize. Keep the current grid
            // usable while stating that the earlier terminal state is no longer proven.
            setContinuationAbsence({ type: 'unavailable', reason: 'source_gap' })
            recordContinuationAbsence({ type: 'unavailable', reason: 'source_gap' })
          }
          viewport.acceptOwnerSize(resize.size)
          if (!terminalGridMatches(terminal, resize.size)) {
            continuationKnown = readingCutKnown = false
            setParserIssue('grid')
          }
          resizeRevision = resize.resizeRevision
          if (++geometrySteps >= TERMINAL_REPLAY_RESIZES_PER_TASK && liveOutputQueue.length > 0) {
            geometrySteps = 0
            await yieldTerminalWork()
          }
          continue
        }
        // 重叠三分（整块已有 / 部分已有 / 真的缺了一段）全在 lib 里判，这里只转发：
        // 「部分已有」曾落到告示分支，于是无缺字节也报缺、且把已显示的内容重写一遍。
        // A dropped startup resize is queued before the bytes it governed. Apply that owner
        // fact above before recovering those bytes: alternate buffers cannot reflow columns
        // discarded while parsing on the old grid.
        // take() stops at the next hole. Only the prefix can be missing, so
        // defer copying and masking the batch until the parser cursor settles.
        const throughByte = Math.max(droppedPendingThrough, taken.batch[0]!.startByte)
        if (throughByte > cursor) {
          // A replay can include the queued query itself. Only parse the missing prefix
          // as history so the original live bytes keep their parser side effects.
          await backfillRetainedOutput(throughByte)
          if (disposed) return
        }
        const composed = delivery.compose(taken.batch, cursor)
        if (composed.gap) {
          await cancelSequenceAcrossGap()
          if (disposed) return
        }
        if (composed.dataBytes.byteLength === 0) {
          // 整批都已在屏上。cursor 仍要跟上（它只增不减），否则同一批会被反复认成新字节。
          cursor = composed.cursor
          continue
        }
        geometrySteps = 0
        const data = composed.dataBytes
        const nextCursor = composed.cursor
        const guard = guardLiveReplies(taken.unclassifiedNativeReplies, nextCursor)
        // At capacity baseY stays fixed while the oldest lines are trimmed. One
        // marker follows those shifts across writes, without sampling line text.
        const buffer = terminal.buffer.active
        if (buffer.type === 'normal' && buffer.baseY > 0 &&
            (!historyMarker || historyMarker.isDisposed || historyMarker.line < buffer.baseY / 2)) {
          historyMarker?.dispose()
          historyMarker = terminal.registerMarker(-buffer.cursorY)
        }
        const beforeLine = historyMarker?.line
        try {
          liveWrite = writeOutput(data, 'live')
          await liveWrite
        } catch (error) {
          // xterm may have consumed part of this write. Raw backfill cannot prove which part.
          pendingLiveRepair = { through: nextCursor, beforeLine }
          throw error
        } finally {
          liveWrite = undefined
          guard?.dispose()
        }
        if (!disposed) parserAppliedBytes = nextCursor
        cursor = nextCursor
        if (liveOutputQueue.length > 0) await yieldLiveBatch()
      }
      // The bounded startup queue can retain only geometry after dropping its byte prefix.
      // Leading owner sizes have now landed even when no live byte batch remains.
      if (!disposed && !liveDrainAtBoundary() && pendingLiveRepair === null && droppedPendingThrough > cursor) await backfillRetainedOutput(droppedPendingThrough)
      if (liveGapRedrawPending && canControlRunRef.current && !disposed && !liveDrainAtBoundary()) {
        liveGapRedrawPending = false
        try {
          const redrawn = await viewport.requestContentRedraw()
          if (redrawn) setReplayGap(false)
        } catch (error) {
          console.warn('[terminal] failed to redraw after live output gap', error)
        }
      }
    }

    const scheduleLiveOutputDrain = (output?: TerminalLiveChange, continuous = false): void => {
      if (disposed) return
      if (output && 'size' in output && output.resizeRevision <= resizeRevision) return
      if (output) delivery.admit(output, continuous)
      if (liveDrain || liveDrainAtBoundary() || !liveOutputCanDrain()) return
      const drain = drainLiveOutput().catch((error) => {
        if (disposed) return
        readingCutKnown = continuationKnown = false
        incidents?.capture('terminal-continuation-unavailable', 'observation-unavailable', error)
        setAttachmentFailure({ step: 'Applying this Region’s live output',
          message: presentError(error).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') })
      })
      liveDrain = drain
      void drain.finally(() => {
        liveDrain = null
        // A late event can arrive in the same turn the drain observes an empty queue. Keep the
        // queue live without turning it into a second output owner.
        resumeLiveOutputDrain()
      }).catch(() => {})
    }
    const resumeLiveOutputDrain = (): void => {
      if (liveOutputQueue.length > 0 || (liveGapRedrawPending && canControlRunRef.current)) scheduleLiveOutputDrain()
    }
    const drainAcceptedLiveOutput = async (merge?: { throughByte: number; resizeRevision: number }): Promise<void> => {
      delivery.flush()
      if (!liveDrain) {
        if (merge) liveDrainBoundary = 'refresh-merge'
        return
      }
      // Capture only work already admitted to this Region. The current drain also owns any
      // batch it has taken out of the queue whose parser callback has yet to confirm it.
      const boundary = { throughByte: Math.max(cursor, droppedPendingThrough), resizeRevision }
      for (const item of liveOutputQueue) {
        if ('snapshot' in item) {
          boundary.throughByte = Math.max(boundary.throughByte, item.snapshot.run.latestOutputBytes)
          boundary.resizeRevision = Math.max(boundary.resizeRevision, item.snapshot.resizeRevision)
        } else if ('size' in item) {
          boundary.throughByte = Math.max(boundary.throughByte, item.throughByte)
          boundary.resizeRevision = Math.max(boundary.resizeRevision, item.resizeRevision)
        } else {
          boundary.throughByte = Math.max(boundary.throughByte, item.endByte)
        }
      }
      // During refresh the stream can already contain events beyond the reply. Consume
      // the admitted overlap as live (including parser replies), never wait for the tail.
      liveDrainBoundary = merge ? {
        throughByte: Math.min(boundary.throughByte, merge.throughByte),
        resizeRevision: Math.min(boundary.resizeRevision, merge.resizeRevision)
      } : boundary
      try {
        await observeRead(liveDrain, observationLifetime.signal)
      } finally {
        liveDrainBoundary = merge ? 'refresh-merge' : null
        if (!merge) resumeLiveOutputDrain()
      }
    }
    const accept = (event: RuntimeEvent): void => {
      const core = event.event
      if (event.hostId === session.control.hostId && core.type === 'connection-state' && core.state === 'restored') initialRecovery?.ownerRestored()
      if (event.hostId !== session.hostId ||
        (core.type !== 'terminal-output' && core.type !== 'terminal-resized' && core.type !== 'terminal-snapshot' && core.type !== 'attachment-state') ||
        core.run.runId !== session.control.run.runId) return
      if (core.type === 'attachment-state') {
        incidents?.capture(core.state === 'restored' ? 'terminal-recovered' : 'terminal-attach-failed',
          core.state === 'restored' ? 'observation-restored' : 'observation-unavailable',
          core.state === 'restored' ? undefined : { code: core.diagnostic.code })
        if (core.state === 'restored') {
          if (pendingLiveRepair === null) setAttachmentFailure(null)
        } else setAttachmentFailure({ step: 'Observing this Region’s output',
          message: `${core.diagnostic.code}: ${core.diagnostic.message} Last confirmed output byte: ${core.afterByte}.` })
        return
      }
      if (core.type === 'terminal-snapshot') {
        // An in-flight parser can still reject after this snapshot arrives.
        const preserve = readyForLiveOutput && (liveDrain !== null || pendingLiveRepair !== null)
        nativeClipboardOnly ||= core.run.terminalReplyProfile === 'xterm_sixel_with_default_colors'
        delivery.admitSnapshot(core, preserve)
        if (readyForLiveOutput) scheduleLiveOutputDrain()
        return
      }

      // Extract only the original bytes, reply ownership and grid. The transport
      // event has no role in either queue once it has passed the Run check.
      let item: TerminalLiveChange
      let continuous = false
      if (core.type === 'terminal-resized') {
        item = { size: { cols: core.cols, rows: core.rows }, throughByte: core.throughByte, resizeRevision: core.resizeRevision }
        incidents?.mark('resize')
      } else {
        nativeClipboardOnly ||= core.terminalReplies?.profile === 'xterm_sixel_with_default_colors'
        item = terminalLiveOutputChunk(core)
        const { dataBytes, startByte, endByte } = item
        continuous = startByte === latestObservedOutputBytes
        latestObservedOutputBytes = Math.max(latestObservedOutputBytes, endByte)
        if (dataBytes.byteLength > 0) observeOutput()
      }

      if (readyForLiveOutput) return scheduleLiveOutputDrain(item, continuous)
      pending.push(item)
      if ('dataBytes' in item) pendingBytes += item.endByte - item.startByte
      while (pending.length > MAX_PENDING_OUTPUT_EVENTS || pendingBytes > MAX_PENDING_OUTPUT_BYTES) {
        const dropped = pending.shift()!
        if ('size' in dropped) droppedPendingResize = dropped
        else {
          pendingBytes -= dropped.endByte - dropped.startByte
          droppedPendingThrough = Math.max(droppedPendingThrough, dropped.endByte)
        }
      }
    }
    let disposeEvents = () => {}
    try { disposeEvents = sessions.onEvent(event => { if (sessionSource) services.apply(event); accept(event) }, session.control) }
    catch (error) { reportError(error) }
    /**
     * 输入的唯一出口。四条通路（onData、onBinary、OSC 回复、Shift+Enter）都送进这里——
     * 少卡一条就等于没卡，用户总会找到那一条。
     *
     * 闸不写在这里：`terminalInputSender` 把「判定 + 送出」一起收在 lib 里，所以这个组件里
     * 没有一个可以写反的 `if`。此前三处各写一个 `if (acceptsInputNow())`，把它们一起取反
     * 76 条断言全绿——文本守卫数得出闸的**个数**，数不出**极性**。
     *
     * onData 与 onBinary 是同一件事（用户输入）的两个编码面，共用这同一把闸：xterm 对鼠标上报
     * 有两个出口——SGR 编码（程序开了 DECSET ?1006）走 onData，是 ASCII；只开旧式协议
     * （?1000/?1002/?1003 或 ?9 而没开 ?1006）时坐标字节可能 ≥128、是 latin1 语义，xterm 为了
     * 不被 UTF-8 破坏改走 onBinary。少订阅 onBinary，旧式鼠标 TUI（很多 ncurses 程序、旧配置的
     * vim/htop）里鼠标就**完全没反应**，而现代 TUI 里鼠标正常——极难归因到这里。编码差异只在
     * 源头处理（见 subscribeTerminalInput / encodeTerminalBinaryInput）：latin1 字节必须以
     * Uint8Array 身份透传，否则 SDK 的 UTF-8 编码会把 0x80 拆成 0xC2 0x80、坐标毁掉。
     */
    const sendDirect = terminalInputSender({
      accepts: acceptsCurrentInput,
      replaying: () => replayingContinuation || pendingLiveRepair !== null || historicalOutputDepth > 0,
      write: (data, source) => {
        if (!readOnlyRef.current) {
          const startedAt = rendererPerformance.start()
          const observation = rendererPerformance.beginInputRequest(source === 'user' ? 'user' : 'protocol', startedAt, {
            hostId: session.control.hostId, sessionId: session.control.kind === 'agent' ? session.control.agentSessionId : null, runId: session.control.run.runId }, data)
          let request: Promise<void>
          try { request = sessions.write(session.control, data, source, observation.parent) }
          catch (error) { observation.fail(); throw error }
          observation.observe(request)
          if (source === 'user') interaction.observeWriteRequest(request, startedAt)
          void request.catch(reportError)
        }
      }
    })
    const sendInput: typeof sendDirect = (data, source) => {
      delivery.flush()
      if (repairEffects && source === 'terminal-protocol') repairEffects.push(() => sendDirect(data, source))
      else sendDirect(data, source)
    }
    const pasteInput = createTerminalPasteInput(terminal, (text, terminalData) => {
      delivery.flush()
      terminalInputSender({
        accepts: acceptsCurrentInput,
        write: () => {
          if (!readOnlyRef.current) {
            const startedAt = rendererPerformance.start()
            const observation = rendererPerformance.beginInputRequest('paste', startedAt, {
              hostId: session.control.hostId, sessionId: session.control.kind === 'agent' ? session.control.agentSessionId : null, runId: session.control.run.runId })
            let request: Promise<void>
            try { request = sessions.paste(session.control, text, terminalData, observation.parent) }
            catch (error) { observation.fail(); throw error }
            observation.observe(request)
            void request.catch(reportError)
          }
        }
      })(terminalData)
    })
    pasteTargetRef.current = pasteInput
    const input = subscribeTerminalInput(terminal, (data, source) => {
      if (!pasteInput.consume(data)) sendInput(data, source)
    })
    const oscHandlers = installTerminalOscHandlers(terminal, {
      isReplaying: () => !repairEffects && (replayingContinuation || pendingLiveRepair !== null || historicalOutputDepth > 0),
      respondFromRenderer: session.kind === 'terminal',
      isNativeClipboardOnly: () => nativeClipboardOnly,
      sendInput: (data) => sendInput(data, 'terminal-protocol'),
      // PTY 里的 TUI（nvim / fzf / lazygit）用 OSC 52 往剪贴板写。走的是和 Cmd+C 同一个出口，
      // 所以失败同样响亮报错，不会静默丢。
      writeClipboard: (text) => {
        if (repairEffects) repairEffects.push(() => { void copyTextToClipboard(text, reportError) })
        else void copyTextToClipboard(text, reportError)
      }
    })
    // 原生 Cmd+V 是 Electron 的 editMenu role，不经过应用的任何 JS，只能在 DOM 层截。装在
    // terminal.element（xterm 自己那棵子树的根，terminal.open 之后才存在）而不是 root 上，是**结构性
    // 作用域**：粘贴目标只可能是它子树里那个 helper textarea，而终端搜索框那个 input 是 root 的另一个
    // 孩子、不在这棵子树里——往搜索框粘贴天然走不到这里，不需要在运行期比对 event.target。
    // 理由与 xterm「只包不转义」的证据见 terminal-paste.ts。
    //
    // element 在 open() 之后必然在场，但类型上是可选的。缺席时**响亮**说出来：那意味着原生 Cmd+V
    // 这条路完全没有消毒，而它恰恰是更常用的那条——静默兜底会把一个安全缺口伪装成正常启动。
    const pasteHost = terminal.element
    if (!pasteHost) {
      console.warn('[terminal] xterm element missing after open(); native paste will not be sanitized')
    }
    const pasteSanitizer = pasteHost ? installTerminalPasteSanitizer(pasteHost, pasteInput) : () => {}
    // 终端作用域的键判定统一从注册表匹配（scope 'terminal'），命中之后做什么由
    // terminalShortcutHandlers 提供——那一层是纯的，能被直接调用并断言后果。此前这些分支内联在
    // 这里，运行期够不着：把任一分支的体掏空，整族测试照旧全绿而那个键对用户彻底失效。
    // 终端键的判定与吞键全在 terminalKeyEventHandler 里，这里刻意只剩一句转发：把逻辑留在组件
    // 内时它运行期够不着（renderToStaticMarkup 不跑 effect，更不会触发 xterm 的键回调），于是
    // 「分支体被掏空」「回调开头插一句早退」这两种变异都能在全绿下存活。壳里没有语句可插，
    // 那两族变异就都落在 terminal-shortcuts.test.ts 的射程里。
    //
    // Paste 刻意没有条目，理由有两层。其一：本回调返回 false 不会 preventDefault（xterm 的 _keyDown
    // 在 cancel() 之前就返回），所以原生 Edit→Paste 路径照旧触发；在这里也处理会让同一份文本贴两次。
    // 其二：原生 Cmd+V 走的是浏览器 paste 事件，压根不经过键回调——它由
    // installTerminalPasteSanitizer 在 terminal.element 上以捕获期接管（见 terminal-paste.ts），
    // 那才是「粘贴的字节要不要消毒」这件事的落点。
    terminal.attachCustomKeyEventHandler(
      terminalKeyEventHandler({
        matchTerminalShortcut: (event) => matchShortcut(event, isMac, { scope: 'terminal' }),
        hasSelection: () => terminal.hasSelection(),
        sendInput,
        kittyKeyboardActive: () => terminal.modes.kittyKeyboardFlags > 0,
        setSearchOpen,
        readSelection: () => terminalSelectionText(terminal),
        writeClipboard: (text) => {
          void copyTextToClipboard(text, reportError)
        },
        clear: () => {
          terminal.clear()
          readingCutKnown = false
        }
      })
    )

    /**
     * 揭示的兜底时限（AGENTS.md《健康能力与未知状态》）。
     *
     * 恢复态此前只有两个出口——全链成功、attach 抛错——所以链上任一处"既不成功也不抛错"就是
     * 永久转圈，而 ctxmux / Run / PTY 全都好着。这个 timer 是那一类的唯一出口：到点把画布交还
     * 用户，并置 `revealOverdue` 让服务窗说清情况。用 `setTimeout` 而非 `setInterval`——后者是
     * 常驻开销，且在 retention 测试的黑名单里。
     */
    const reveal = (forced = false, clearNotice = true): void => {
      if (disposed) return
      if (!revealed) {
        revealed = true
        incidents?.mark('revealed')
        setHydrating(false)
      }
      // A late successful attach/replay supersedes the deadline notice. The local `revealed` guard
      // still prevents a second DOM transition, while this state update removes a stale warning.
      if (clearNotice) setRevealOverdue(forced)
    }
    // Dedicated sources may already hold a lease. Only schedule this window's
    // own first read, before starting the Region preference and reveal clocks.
    const opening = !visibleRef.current && !sessionSource ? backgroundTerminalOpening(session.control.hostId) : undefined
    let revealDeadline: ReturnType<typeof setTimeout> | undefined
    const startRevealDeadline = () => new Promise<undefined>(releaseReadingWait => {
      const revealStartedAtMs = Date.now()
      revealDeadline = setTimeout(() => {
        releaseReadingWait(undefined)
        if (disposed) return
        const decision = terminalRevealDecision({
          revealed,
          startedAtMs: revealStartedAtMs,
          nowMs: Date.now(),
          deadlineMs: TERMINAL_REVEAL_DEADLINE_MS
        })
        if (!decision.reveal) return
        attachDeadlineOccurrence = incidents?.capture('terminal-reveal-deadline', 'reveal-deadline') ?? null
        // 强制揭示绝不静默：先记账，再揭示。
        reveal(decision.overdue)
      }, TERMINAL_REVEAL_DEADLINE_MS)
    })

    const attach = async (refresh = false, automatic = false): Promise<void> => {
      if (!refresh && opening) await opening.ready
      if (disposed) return
      const readingDeadline = refresh ? undefined : startRevealDeadline()
      incidents?.begin(refresh ? 'refresh-requested' : 'attach-requested')
      // Freeze the old state before refreshSession or any output connection replacement runs.
      const refreshOccurrence = refresh ? incidents?.capture('terminal-refresh', 'refresh-requested', undefined,
        automatic ? initialFailureOccurrence : undefined) : undefined
      const completeRefresh = () => {
        if (refresh && !disposed) incidents?.capture('terminal-refresh', 'refresh-completed', undefined, refreshOccurrence ?? null)
      }
      const preserve = refresh && readyForLiveOutput
      // A missing Run is authoritative only when the original attachment request rejects.
      let phase: 'prepare' | 'attach' | 'replay' | 'present' = 'prepare'
      try {
        if (refresh && !automatic) {
          // Refresh supplemental Session facts independently. The attachment below
          // carries its own exact original identity and authoritative Run receipt.
          const revision = ++sessionRefreshRevision
          void observeRead(refreshSessionRef.current ? refreshSessionRef.current(session.control) : useAppStore.getState().refreshSession(session.id), observationLifetime.signal).then(metadata => {
            if (disposed || revision !== sessionRefreshRevision) return
            if (!metadata || metadata.control.hostId !== session.control.hostId || metadata.control.run.runId !== session.control.run.runId) {
              throw new Error('Session facts did not confirm this original Run. The original Region is kept.')
            }
            setSessionRefreshFailure(null)
          }).catch(error => {
            if (!disposed && revision === sessionRefreshRevision) setSessionRefreshFailure(error instanceof Error ? error.message : String(error))
          })
        }
        await drainAcceptedLiveOutput()
        if (disposed) return
        const requestedByte = cursor
        const requestedRevision = resizeRevision
        const region = readingRegion()
        if (!refresh && region) {
          const initial = sessionSource?.initialReading
          savedReading = initial?.regionId === region ? await initial.saved : await loadTerminalRegionReading(
            region, readingSource, () => !disposed, readTerminalRegionPreference(region, observationLifetime.signal, readingDeadline))
          if (disposed) return
          // Hiding a member closes its handle while the original canvas can stay mounted.
          if (initial?.signal.aborted) { clearTimeout(revealDeadline); return }
        }
        const requestedPosition = region ? terminalRegionReadPosition(region, readingSource) : undefined
        const readingRequest = attachmentId === null && region ? { kind: 'terminal-read' as const, ...(requestedPosition ? { position: requestedPosition } : {}) } : undefined
        const observeAttachment = (request: typeof readingRequest) => observeTerminalAttachment(refresh
          ? sessions.refreshAttachment(session.control, attachmentId, request ? 0 : requestedByte, ...(request ? [request] : []))
          : sessions.attach(session.control, 0, ...(request ? [request] : [])),
        observationLifetime.signal, attachmentId, sessions.detach.bind(sessions))
        let readingUnavailable = false
        phase = 'attach'
        const result = await attachTerminalReading(readingRequest, observeAttachment, () => disposed, () => { readingUnavailable = true })
        opening?.release()
        phase = 'present'
        if (disposed) {
          if (attachmentId === null) await sessions.detach(result.attachmentId)
          return
        }
        attachmentId = result.attachmentId
        initialRecovery?.acquired()
        const sameSession = session.kind === 'agent'
          ? result.session.kind === 'agent' && result.session.control.agentSessionId === session.control.agentSessionId
          : result.session.kind === 'terminal' && result.session.control.runId === session.control.runId
        if (!sameSession || result.session.hostId !== session.hostId ||
          result.session.control.hostId !== session.control.hostId || result.session.control.run.runId !== session.control.run.runId) {
          throw new Error('The attachment observation did not confirm this original Session and Run. The original Region is kept.')
        }
        latestObservedOutputBytes = Math.max(latestObservedOutputBytes, result.session.latestOutputBytes)
        incidents?.mark('attach-received')
        if (result.terminal.type === 'not-requested') throw new Error('The Runtime did not provide the requested terminal representation.')
        const restored = result.terminal.type === 'basic-vt'
        if (preserve) {
          // Only the merge owns the parser. The original stream keeps running
          // throughout the request, including protocol replies to live bytes.
          await drainAcceptedLiveOutput({ throughByte: result.session.latestOutputBytes, resizeRevision: result.resizeRevision })
          if (disposed) return
          const bytes = result.session.latestOutputBytes
          const behind = bytes < cursor || result.resizeRevision < resizeRevision
          const ahead = bytes > cursor || result.resizeRevision > resizeRevision
          if (behind && ahead) {
            throw new Error('The refreshed output cannot be ordered against the current terminal size. The live stream is kept.')
          }
          // At the same position a valid checkpoint can still supply missing
          // history. An older gap cannot invalidate bytes already seen live.
          const advanced = cursor > requestedByte || resizeRevision > requestedRevision
          if (behind || (!ahead && advanced && !restored)) return completeRefresh()
        }
        const hasReplay = restored || result.replay.some((chunk) => chunk.dataBytes.byteLength > 0)
        if (!preserve && !restored && result.currentSize) {
          viewport.acceptOwnerSize(result.currentSize)
          if (!terminalGridMatches(terminal, result.currentSize)) setParserIssue('grid')
        }
        setReplaySizeUnknown(hasReplay && !restored && result.currentSize === null)
        if (result.terminal.type === 'unknown' || result.terminal.type === 'unavailable') setContinuationAbsence(result.terminal)
        if (result.gap && !restored && result.gap.firstAvailableByte > cursor) {
          recordOutputGap()
          setReplayGap(true)
          setRuntimeHistoryGap(true)
          if (pendingLiveRepair === null) skipUnparsedOutput(result.gap.firstAvailableByte)
        }
        if (hasReplay) observeOutput()
        phase = 'replay'
        const recoveringWrite = pendingLiveRepair !== null
        let readingRestored = false
        const restoreReading = () => {
          const regionId = readingRegion()
          if (!regionId || !stopReadingIntent || newReadingIntent) return false
          const reading = takeTerminalRegionReading(regionId, readingSource, { throughByte: cursor, resizeRevision, ...(readingSeedId ? { seedId: readingSeedId } : {}) }, terminal)
          if (!reading) return false
          viewportMemoryRef.current = reading.viewport
          restoreRememberedViewport(terminal)
          rememberViewport(terminal)
          if (reading.selection) terminal.restoreSelection(reading.selection, true)
          readingRestored = true
          return true
        }
        const continued = await applyContinuation({
          run: { ...session.control.run, latestOutputBytes: result.session.latestOutputBytes },
          terminal: result.terminal, replay: result.replay, resizeRevision: result.resizeRevision
        }, preserve, requestedPosition ? restoreReading : undefined)
        phase = 'present'
        if (disposed) return
        if (recoveringWrite && !continued) {
          incidents?.capture('terminal-replay-failed', 'refresh-failed', undefined, refreshOccurrence ?? null)
          reveal()
          return
        }
        setAttachFailed(false)
        if (pendingLiveRepair === null) setAttachmentFailure(null)
        if (preserve) {
          // The live buffer already tracks scrolling and preserveResizeReading
          // follows its cells through reflow. A pre-request row can now be stale.
          reveal()
          return completeRefresh()
        }
        refreshHistoryBoundary(terminal)
        if (continued && !readingRestored) restoreReading()
        // A Region can outlive its persisted preference. Even a proven old cut
        // may lose the exact row when later output trims the restored buffer.
        const anchor = viewportMemoryMarkerRef.current
        const trimmed = readingRestored && anchor?.terminal === terminal && anchor.marker.isDisposed
        readingUnconfirmed = newReadingIntent !== 'moved' && (trimmed ||
          ((savedReading !== null || requestedPosition !== undefined) && (readingUnavailable || !readingRestored)))
        if (readingUnconfirmed) setReadingPositionUnavailable(true)
        else stopReadingIntent?.()
        // Only the first hidden frame belongs to initial positioning. The reveal deadline may
        // already have made this buffer readable; a late replay must preserve the user's scroll.
        if (!revealed && visibleRef.current) restoreRememberedViewport(terminal)
        // 画面正确真正依赖的就是上面这些字节写完——隐藏画布的正当理由到此结束，先揭示。
        // 恢复收尾（live 视口同步 / gap redraw）继续跑，但不再决定画面何时可看：它经
        // api.sessions.resize 与 attach 争用同一把按 Run 串行的锁，排在揭示之前时，该 Run 上
        // 任一不 settle 的操作都会让一个健康的终端被永久藏起来。
        reveal()
        await finishTerminalReplayRecovery({
          gap: !restored && (Boolean(result.gap) || (hasReplay && result.currentSize === null)),
          canControlRun: canControlRunRef.current,
          startLiveSynchronization: async () => await viewport.startLiveSynchronization(),
          finishReplay: () => viewport.endReplay(hasReplay),
          releaseLiveOutput: async () => {
            readyForLiveOutput = true
            incidents?.mark('live-ready')
            readySinceAt = Date.now()
            replayingContinuation = false
            if (!disposed) setLiveOutputReady(true)
            if (droppedPendingResize) scheduleLiveOutputDrain(droppedPendingResize)
            for (const item of pending) scheduleLiveOutputDrain(item)
            pending.length = 0
            pendingBytes = 0
            // Even a queue consisting only of later size observations can have omitted output.
            if (liveOutputQueue.length > 0 || droppedPendingThrough > cursor) scheduleLiveOutputDrain()
            await drainAcceptedLiveOutput()
          },
          redrawCurrentScreen: async () => {
            const redrawn = await viewport.requestContentRedraw()
            await drainAcceptedLiveOutput()
            return redrawn
          },
          onRedrawError: (error) => console.warn('[terminal] failed to redraw after replay gap', error),
          onRecoveryError: (error) => {
            incidents?.capture('terminal-replay-failed', 'replay-failed', error)
            console.warn('[terminal] live viewport recovery degraded', error)
          }
        })
        completeRefresh()
        if (!disposed && automatic) incidents?.capture('terminal-recovered', 'observation-restored', undefined, initialFailureOccurrence)
        if (!disposed && !refresh && attachDeadlineOccurrence) {
          incidents?.capture('terminal-recovered', 'observation-restored', undefined, attachDeadlineOccurrence)
        }
      } catch (error) {
        if (!disposed) {
          const detail = (error instanceof Error ? error.message : String(error))
            .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
          const applyingReplay = phase === 'replay'
          const failureOccurrence = incidents?.capture(applyingReplay ? 'terminal-replay-failed' : 'terminal-attach-failed',
            refresh ? 'refresh-failed' : applyingReplay ? 'replay-failed' : 'attach-failed', error,
            refreshOccurrence ?? initialFailureOccurrence ?? attachDeadlineOccurrence)
          if (attachmentId === null && !applyingReplay) {
            initialRecovery?.failure(error)
            initialFailureOccurrence = failureOccurrence ?? initialFailureOccurrence
          }
          const vanishedAgentRun = phase === 'attach' && session.kind === 'agent' && isVanishedAgentRunError(error)
          if (!sessionSource && !refresh && vanishedAgentRun && recoverVanishedRunRef.current !== session.control.run.runId) {
            // The durable Agent Session is still the owner. Ask the store to perform the
            // Core continuity decision; when it produces a new Run, this component's existing
            // run-id dependency reattaches the same terminal without a second xterm surface.
            recoverVanishedRunRef.current = session.control.run.runId
            reveal(false, false)
            void useAppStore.getState().recoverSession(session.id).catch(reportError)
            return
          }
          setAttachFailed(true)
          setAttachmentFailure({ step: refresh ? 'Refreshing this Region’s observation' : 'Attaching this Region’s output', message: detail })
          // Preserve an already-visible deadline warning when attach fails late. Clearing it would
          // turn the only honest diagnosis into a silent failure after the canvas was handed back.
          reveal(false, false)
        }
      } finally {
        liveDrainBoundary = null
        if (readyForLiveOutput) resumeLiveOutputDrain()
      }
    }
    let operation: Promise<void> | null = null
    const refreshObservation = (automatic = false): Promise<void> => {
      opening?.promote()
      if (operation) return operation
      initialRecovery?.pause()
      setRefreshingObservation(true)
      const overdue = { step: 'Refreshing this Region’s observation',
        message: 'The observation reply is still pending. Current Run availability and input delivery are unconfirmed.' }
      const waiting = setTimeout(() => {
        if (!disposed) setAttachmentFailure(overdue)
      }, TERMINAL_REVEAL_DEADLINE_MS)
      const current = attach(true, automatic).finally(() => {
        clearTimeout(waiting)
        if (operation === current) operation = null
        if (!disposed) {
          setRefreshingObservation(false)
          setAttachmentFailure(failure => failure === overdue ? null : failure)
        }
        initialRecovery?.settled()
      })
      operation = current
      return current
    }
    initialRecovery = new TerminalInitialObservationRecovery(visibleRef.current,
      () => !disposed && attachmentId === null && operation === null,
      () => refreshObservation(true))
    const observeInitialVisibility = (shown: boolean) => {
      delivery.flush()
      workVisibility?.abort()
      workVisibility = undefined
      if (shown) opening?.promote()
      initialRecovery?.setVisible(shown)
    }
    initialObservationVisibilityRef.current = observeInitialVisibility
    const initial = attach().finally(() => {
      opening?.release()
      if (operation === initial) operation = null
      initialRecovery?.settled()
    })
    operation = initial
    refreshObservationRef.current = refreshObservation
    onObservationRefreshRef.current?.(refreshObservation)

    viewport.observeViewport()
    const focusWindow = root.ownerDocument.defaultView!
    const focusFrame = focusWindow.requestAnimationFrame(() => {
      if (!disposed) focusUnclaimedTerminal(terminal)
    })
    // A full scrollback moves the viewport and selection together when old
    // rows are trimmed. Compare them relative to the original xterm row,
    // but keep the absolute coordinates of the saved byte cut on disk.
    let readingMarker: IMarker | undefined
    const readingIntent = (checkpoint = false) => {
      const reading = captureTerminalReading(terminal)
      if (checkpoint) {
        readingMarker?.dispose()
        const line = reading?.viewport.kind === 'line' ? reading.viewport.line : reading?.selection?.anchor.y
        const buffer = terminal.buffer.active
        readingMarker = line === undefined ? undefined : terminal.registerMarker(line - buffer.baseY - buffer.cursorY)
      }
      if (!reading) return null
      const { viewport, selection } = reading
      const origin = readingMarker?.line ?? 0
      const relative = (point?: IBufferCellPosition) => point && [point.x, point.y - origin]
      return JSON.stringify([viewport.kind === 'line' ? viewport.line - origin : null,
        selection?.mode, selection?.selectAll, relative(selection?.anchor), relative(selection?.active), relative(selection?.minimumEnd)])
    }
    let confirmedIntent: string | null | undefined
    let readingWriteRevision = 0
    const readableRegion = () => readingCutKnown && readyForLiveOutput && !readingUnconfirmed
      ? readingRegion() : undefined
    const readingPending = () => {
      if (!readableRegion()) return false
      const confirmed = confirmedIntent === undefined && savedReading === null ? null : confirmedIntent
      return readingMarker?.isDisposed || confirmed !== readingIntent()
    }
    const checkpointReading = async (): Promise<void> => {
      // The drain advances cursor on this callback before the checkpoint resumes.
      // Wait for this batch only. New output must not extend the save indefinitely.
      if (liveWrite && !disposed && readingPending()) {
        await observeRead(liveWrite, observationLifetime.signal)
        if (disposed) return
      }
      const regionId = readableRegion()
      if (!regionId || linkPreviewWrites > 0) return
      const intent = readingIntent(true)
      const record = rememberTerminalRegionReading(regionId, readingSource, {
        throughByte: cursor, resizeRevision, ...(readingSeedId ? { seedId: readingSeedId } : {})
      }, terminal)
      if (JSON.stringify(record) !== JSON.stringify(savedReading)) {
        // A write can land even when its reply is lost. Returning to the
        // previous value must still reach the original Region's owner.
        const revision = ++readingWriteRevision
        savedReading = undefined
        confirmedIntent = undefined
        await api.ui.writeTerminalRegionReading(regionId, record)
        // Retry and Quit may overlap. An older receipt cannot confirm a newer write.
        if (revision !== readingWriteRevision) return
        savedReading = record
      }
      confirmedIntent = intent
    }
    const releaseCheckpoint = readingRegionId && registerTerminalReadingCheckpoint(readingRegionId, checkpointReading, readingPending)
    return () => {
      disposed = true
      delivery.flush()
      // Pending requests retain this marker; an Error created here would also retain its old effect stack.
      historyAction.current = null
      followLatestRef.current = null
      opening?.release()
      observationLifetime.abort(Symbol('retired-terminal-observation'))
      workVisibility?.abort()
      let disposalFailure: { error: unknown } | undefined
      const cleanup = (release: () => void): void => {
        try { release() } catch (error) { disposalFailure ??= { error } }
      }
      if (stopReadingIntent) cleanup(stopReadingIntent)
      if (releaseCheckpoint) cleanup(releaseCheckpoint)
      cleanup(() => { void checkpointReading().catch(error => reportError(error)) })
      cleanup(() => focusWindow.cancelAnimationFrame(focusFrame))
      cleanup(() => incidents?.mark('observation-unavailable'))
      cleanup(() => initialRecovery.dispose())
      if (initialObservationVisibilityRef.current === observeInitialVisibility) initialObservationVisibilityRef.current = null
      cleanup(() => incidentRender.dispose())
      cleanup(() => interaction.dispose())
      if (refreshObservationRef.current === refreshObservation) {
        refreshObservationRef.current = null
        cleanup(() => onObservationRefreshRef.current?.(null))
      }
      if (observationReaderRef.current === readObservation) observationReaderRef.current = null
      if (switchReaderRef.current === readSwitch) switchReaderRef.current = null
      if (inputGeometryRef.current === inputGeometry) inputGeometryRef.current = null
      cleanup(() => clearTimeout(revealDeadline))
      cleanup(clearLinkPreview)
      cleanup(() => setLinkRequest((current) => {
        const next = current?.terminalGeneration === terminalGeneration ? null : current
        linkRequestRef.current = next
        return next
      }))
      if (terminalRef.current === terminal) { terminalRef.current = null; terminalDocumentRef.current = null }
      if (viewportRef.current === viewport) viewportRef.current = null
      if (searchOwnerRef.current === searchOwner) searchOwnerRef.current = null
      cleanup(() => viewport.dispose())
      cleanup(() => renderReady?.dispose())
      if (webglVisibilityRef.current === synchronizeWebglVisibility) webglVisibilityRef.current = null
      // Each retired owner releases independently; preserve the first original failure.
      cleanup(cancelWebglLoad)
      cleanup(releaseWebgl)
      cleanup(() => oscHandlers.dispose())
      cleanup(searchOwner.release)
      cleanup(() => links.dispose())
      cleanup(pasteSanitizer)
      cleanup(disposeEvents)
      cleanup(() => input.dispose())
      cleanup(() => {
        if (attachmentId !== null) void sessions.detach(attachmentId).catch((error) => {
          console.warn('[terminal] Attachment release was not acknowledged', error)
        })
      })
      if (pasteTargetRef.current === pasteInput) pasteTargetRef.current = null
      cleanup(() => releaseViewportMemoryMarker(terminal))
      cleanup(finishLiveRepair)
      cleanup(() => readingMarker?.dispose())
      cleanup(() => historyMarker?.dispose())
      cleanup(() => observeDisposal('xterm-dispose', () => terminal.dispose()))
      cleanup(releasePerformance)
      cleanup(() => resourceOwners.release())
      if (disposalFailure) throw disposalFailure.error
    }
  }, [session.control.hostId, session.control.run.runId, session.id, sessionSource, readingRegionId, readingSessionId, readingRuntimeId])

  useEffect(() => {
    const root = rootRef.current
    const viewport = viewportRef.current
    if (!visible || !root || !viewport) return
    const document = root.ownerDocument
    let active = true
    // DOM geometry belongs to the displayed view. Ordered Run resizes still use the attachment.
    const observer = new (document.defaultView!.ResizeObserver)(() => {
      if (!active || !visibleRef.current || root.ownerDocument !== document) return
      clearLinkPreview()
      viewport.observeViewport()
    })
    observer.observe(root)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [visible, hostDocument, session.control.run.runId, session.id, sessionSource])

  // Address changes replace only the observation callback, never the terminal/attachment.
  useEffect(() => {
    const regionId = linkOrigin?.regionId
    if (!regionId || sessionSource) return
    return registerTerminalViewObservation({
      regionId,
      sessionId: session.id,
      runId: session.control.run.runId
    }, () => observationReaderRef.current?.(), {
      readOverlapTop: popup => inputGeometryRef.current?.readOverlapTop(popup),
      subscribe: onChange => inputGeometryRef.current?.subscribe(onChange) ?? (() => {})
    })
  }, [linkOrigin?.regionId, session.id, session.control.run.runId, sessionSource])

  async function redrawCurrentScreen(): Promise<boolean> {
    const viewport = viewportRef.current
    if (!canControlRunRef.current || !viewport) return false
    try {
      const redrawn = await viewport.requestContentRedraw()
      // A successful redraw replaces the stale gap notice with a current screen. The replay
      // history remains truncated, but the visible terminal is no longer waiting for recovery.
      if (redrawn) setReplayGap(false)
      return redrawn
    }
    finally { terminalRef.current?.focus() }
  }

  function copyOutput(scope: TerminalOutputCopyScope): void {
    const label = terminalOutputCopyLabels[scope]
    const terminal = terminalRef.current
    if (!terminal) {
      reportError(new Error(`${label} couldn’t read the terminal. Try again when the terminal is ready.`))
      return
    }
    let text: string
    try {
      // The active screen may be an alternate buffer. Only the normal buffer retains session history.
      text = scope === 'visible'
        ? terminalViewportText(terminal.buffer.active, terminal.rows)
        : terminalScrollbackText(terminal.buffer.normal)
    } catch (error) {
      reportError(new Error(`${label} couldn’t read the terminal. ${presentError(error)}`, { cause: error }))
      return
    }
    if (text === '') {
      const result = scope === 'visible' ? 'No visible terminal output.' : 'No retained terminal output.'
      const alternative = terminalOutputCopyLabels[scope === 'visible' ? 'all' : 'visible']
      reportError(new Error(`${result} Clipboard unchanged. You can try ${alternative}.`))
      return
    }
    void copyTextToClipboard(text, error => {
      reportError(new Error(`${label} couldn’t write to the clipboard. ${presentError(error)}`, { cause: error }))
    })
  }

  function pasteClipboard(): void {
    const target = pasteTargetRef.current
    if (!target) return
    void api.ui.readClipboardText().then((text) => {
      // 走 pasteIntoTerminal 而不是 terminal.paste：ESC 怎么办由 Core 那一个函数说了算，
      // 与原生 Cmd+V 那条路（installTerminalPasteSanitizer）以及 provider 投递 prompt 同源。
      if (pasteTargetRef.current === target && text) pasteIntoTerminal(target, text)
    }).catch(reportError)
  }

  function pathMenuActions(link: TerminalPathLink | null) {
    const context = readFileContext()
    const workspaceId = link?.workspace?.id ?? context.workspaceId ?? context.project?.workspaceId
    if (!workspaceId || !linkOriginRef.current) return []
    const runAction = (action: () => Promise<void>) => {
      if (context !== readFileContext()) {
        reportError(new Error('The original file resource changed. Choose the link again to confirm its target.'))
        return
      }
      if (link?.workspace) {
        const origin = displayOriginRef.current
        if (!origin) return
        try { registeredFileContext(link, origin) }
        catch (error) { reportError(error); return }
      }
      void action().catch(reportError)
    }
    return terminalFileMenuActions({ link: link && !link.workspace ? { ...link, path: sessionFileResourcePath(context, link.path) } : link,
      local: !sessionSource && context.placement?.resource.hostId === 'local',
      onReveal: path => runAction(() => api.files.reveal({ kind: 'workspace', workspaceId, path })),
      onOpenSystem: path => runAction(() => api.files.openSystem({ kind: 'workspace', workspaceId, path })) })
  }

  function closeSearch(): void {
    searchOwnerRef.current?.release()
    setSearchOpen(false)
    setSearchNotice(undefined)
    setSearchCount(undefined)
    terminalRef.current?.focus()
  }

  // Toggle actions pass their next value before React commits the state change.
  function searchWith(
    query: string,
    toggles: TerminalSearchToggles,
    previous = false
  ): void {
    searchTerminalFromSurface({
      owner: searchOwnerRef.current,
      query,
      toggles,
      direction: previous ? 'previous' : 'next',
      showNotice: setSearchNotice,
      clearCount: () => setSearchCount(undefined)
    })
  }

  const startupPhase = terminalStartupPhase({
    hydrating,
    attachFailed,
    agent: session.kind === 'agent',
    running: canControlRun,
    hasOutput,
    revealOverdue
  })

  const revealNotice = serviceNoticeToRender(
    classifyServiceNotice(
      terminalRevealServiceOutcome({
        overdue: revealOverdue,
        processState: session.processState,
        liveReady: liveOutputReady
      }), observationAvailable
    )
  )
  const replayGeometryNotice = serviceNoticeToRender(classifyServiceNotice(
    terminalReplayGeometryOutcome(replaySizeUnknown, session.processState, parserIssue), observationAvailable
  ))
  const viewportSyncNotice = serviceNoticeToRender(classifyServiceNotice(
    terminalViewportSyncOutcome(viewportSyncFailed, session.processState), observationAvailable
  ))
  const liveInputAvailable = !readOnly && terminalAcceptsInput({ canControlRun, acceptsInput })
  const continuationNotice = serviceNoticeToRender(classifyServiceNotice(
    terminalContinuationOutcome(continuationAbsence, session.processState, liveInputAvailable), observationAvailable
  ))
  const sessionObservationNotice = serviceNoticeToRender(classifyServiceNotice(nativeSessionServiceOutcome(session, nativeService, observationAvailable), observationAvailable)) ??
    (session.kind === 'agent' ? serviceNoticeToRender(classifyServiceNotice(agentSessionServiceOutcome(session), observationAvailable)) : null)
  const hookIngressNotice = serviceNoticeToRender(classifyServiceNotice(hookIngressServiceOutcome(session), observationAvailable))
  const hookDeliveryNotice = serviceNoticeToRender(classifyServiceNotice(hookDeliveryServiceOutcome(session), observationAvailable))
  const connectionObservations = terminalConnectionNotices(session, connectionWarnings, nativeService, services.evidence(session))
  if (unclassifiedReplyThrough !== null) connectionObservations.push({
    id: 'terminal-reply-classification',
    cause: String(unclassifiedReplyThrough),
    notice: { kind: 'indeterminate', notice: {
      step: 'Confirming terminal replies',
      mode: `Reply classification was unavailable through output byte ${unclassifiedReplyThrough}. The Run was last observed ${session.processState}. Existing output and input remain available on the original terminal.`,
      restore: 'Refresh observation to reconnect to the original terminal while preserving its existing input.'
    } }
  })
  const sessionRefreshNotice = sessionRefreshFailure ? { kind: 'indeterminate' as const, notice: {
    step: 'Refreshing Session details', mode: sessionRefreshFailure,
    restore: 'Refresh observation to reread these details. Original terminal output and input keep their own confirmed state; no input is replayed.'
  } } : null
  const attachmentNotice = attachmentFailure ? { kind: 'indeterminate' as const, notice: {
    step: attachmentFailure.step,
    mode: `${attachmentFailure.message} The original Run was last observed ${session.processState}. This read does not determine current Run availability or input delivery. Your Session, history and draft are kept.`,
    restore: 'Refresh observation to re-read this Session and reopen its output connection. Unknown Input is never replayed.'
  } } : null
  const writeObservationNotice = writeObservationFailure?.scope === writeObservationScope ? { kind: 'indeterminate' as const, notice: {
    step: writeObservationFailure.step,
    mode: `${writeObservationFailure.message} This observation does not determine Run availability or input delivery. Completed parser callbacks retain their original byte progress. Your Session, history and draft are kept.`,
    restore: 'Continue using this terminal and inspect current write metrics in Performance. Refreshing output does not reconstruct this failed observation.'
  } } : null
  const historyNotice = hydrating ? null : historyPolicyFailure ? {
    id: 'history-policy', cause: 'history-policy-observation-unavailable', notice: { kind: 'indeterminate' as const, notice: {
      step: 'Confirming the original terminal history policy',
      mode: `${historyPolicyFailure} The existing canvas, Run and input are kept. This observation does not report a Runtime history gap.`,
      restore: 'Refresh observation to retry the original Run’s history policy and checkpoint.'
    } }
  } : historyRead && (historyRead.page || (historyRead.firstAvailableByte ?? historyRead.afterByte) < historyRead.throughByte) ? {
    id: 'history-read', cause: 'retained-history-read-failed', occurrence: String(historyRead.afterByte),
    notice: { kind: 'indeterminate' as const, notice: {
      step: historyRead.pending ? 'Reading earlier output…' : historyRead.page ? 'Earlier output' : 'Couldn’t read earlier output',
      mode: historyRead.page ? 'Original output, shown as text.'
        : `${runtimeHistoryGap ? 'Runtime reported a history gap. A later retained-history read failed.' : 'Earlier output may still be available.'} ${liveInputAvailable ? 'Live input remains available.' : 'This terminal is not currently accepting input.'}`,
      restore: historyRead.failure ?? (historyRead.page ? '' : 'Retry here without restarting the terminal.')
    } }
  } : replayGap || runtimeHistoryGap ? {
    id: 'history-gap', cause: replayGap ? 'attachment-replay-gap' : 'runtime-retained-history-gap', notice: TERMINAL_GAP_NOTICE
  } : readingPositionUnavailable ? {
    id: 'reading-position', cause: 'original-reading-position-unavailable', notice: { kind: 'indeterminate' as const, notice: {
      step: 'Original terminal reading position unavailable',
      mode: 'Available history is shown. The saved line could not be confirmed on this terminal.',
      restore: 'Scroll to continue reading the retained history.'
    } }
  } : null

  return (
    <Fragment>
      <TerminalContextMenu
        historyBoundary={!hydrating && !historyReadFailure && !replayGap && !runtimeHistoryGap ? historyBoundary : null}
        observeHistoryBoundary={observeHistoryBoundary}
        pathActions={pathActions ?? []}
        contextSource={{
          identity: JSON.stringify([session.id, session.control]),
          instance: () => terminalRef.current,
          captureSelection: () => terminalSelectionText(terminalRef.current),
          read: point => ({
            mouseTrackingMode: terminalRef.current?.modes.mouseTrackingMode ?? mouseTrackingMode,
            pathActions: pathMenuActions(point && rootRef.current ? terminalPathAtPointer(
              terminalRef.current, rootRef.current, point.clientX, point.clientY, linkScope()
            ) : null)
          })
        }}
        identityActions={terminalIdentityMenuActions({
          // 身份取**这一格自己的** session，不从 store 读当前活跃会话：用户右键的那一格往往
          // 恰恰不是聚焦的那一格（分屏下尤其），从 store 取会复制出邻座的身份。
          // Agent 链接沿 control 的语义身份；presentation.id 可以与它不同。
          sessionId: session.kind === 'agent' ? session.control.agentSessionId : session.id,
          sessionKind: session.kind,
          // 复用全 renderer 唯一那个写剪贴板的出口（clipboard-copy.ts），与上面三条 Copy 同一条路。
          writeClipboardText: async (text) => { await copyTextToClipboard(text, reportError) }
        })}
        mouseTrackingMode={mouseTrackingMode}
        onCopy={text => { void copyTextToClipboard(text, reportError) }}
        onCopyScrollback={() => copyOutput('all')}
        onCopyViewport={() => copyOutput('visible')}
        onPaste={pasteClipboard}
        onSelectAll={() => terminalRef.current?.selectAll()}
        onSearch={() => setSearchOpen(true)}
        onScrollToBottom={() => followLatestRef.current?.()}
        onClear={() => terminalRef.current?.clear()}
      >
        <div
          className={`terminal-view${historyNotice?.id === 'history-policy' ? ' terminal-view--history-policy' : ''}`}
          style={{ backgroundColor: themeId === 'workspace' ? 'var(--surface-0)' : terminalTheme(themeId).background }}
        >
          <div
            className={`terminal-view__xterm ${hydrating ? 'terminal-view__xterm--hydrating' : ''}`}
            ref={rootRef}
            onWheelCapture={clearLinkPreview}
            onPointerLeave={clearLinkPreview}
            onPointerDown={(event) => {
              clearLinkPreview()
              if (event.button === 2) {
                // 菜单即将打开，此刻采样鼠标上报模式。选区为空时**尤其**要采——那正是
                // 需要解释「为什么 Copy 是灰的」的情形，若只在有选区时采样，提示永远不会出现。
                const mode = terminalRef.current?.modes.mouseTrackingMode
                if (mode) setMouseTrackingMode(mode)
                setPathActions(pathMenuActions(terminalPathAtPointer(
                  terminalRef.current,
                  event.currentTarget,
                  event.clientX,
                  event.clientY,
                  linkScope()
                )))
              } else {
                setPathActions(null)
              }
              linkPressRef.current = { x: event.clientX, y: event.clientY, altKey: event.altKey, fileContext: readFileContext() }
              terminalRef.current?.focus()
            }}
          />
          {linkPreview ? (
            <div
              className="terminal-link-preview"
              ref={linkPreviewElementRef}
              style={{ visibility: 'hidden' }}
              data-placement={linkPreview.placement}
              role="tooltip"
            >
              <span className="terminal-link-preview__url">
                {linkPreview.kind === 'file' ? linkPreview.label : linkPreview.url}
              </span>
              <span className="terminal-link-preview__hint">
                {linkPreview.kind === 'object' ? 'AgentMux link · Click to open in AgentMux' : linkPreview.kind === 'http'
                  ? `Web link · Click to choose · ${isMac ? '⌘' : 'Ctrl'}+click: system`
                  : `Workspace file · ${linkPreview.system === 'local' ? 'Click to open with system'
                    : linkPreview.system === 'unavailable' ? 'Local opening unavailable' : 'Click to open file'}`}
              </span>
            </div>
          ) : null}
          {startupPhase === 'restoring' ? (
            <FullPageLoadingSurface
              key="terminal-recovery"
              scope="region"
              visible={visible}
              phase="recovering"
              eyebrow="Terminal recovery"
              title="Restoring terminal"
              detail="Replaying retained output and confirming the viewport before live bytes return."
              supplement={session.kind === 'agent' ? <SessionRecap session={session.control} presentationId={session.id} visible={visible} /> : null}
              details={{ summary: 'Recovery details', content: <dl>
                <dt>Session</dt><dd>{session.label}</dd>
                <dt>Run</dt><dd>{session.control.run.runId}</dd>
                <dt>Process</dt><dd>{session.processState}</dd>
              </dl> }}
            />
          ) : null}
          {startupPhase === 'starting-agent' && session.kind === 'agent' ? (
            <FullPageLoadingSurface
              key="terminal-recovery"
              scope="region"
              visible={visible}
              phase="loading"
              eyebrow="Terminal attach"
              title={`Starting ${agentProviderLabel(session.providerId)}`}
              detail="Waiting for the first terminal output before handing the Region to the Agent."
              supplement={<SessionRecap session={session.control} presentationId={session.id} visible={visible} />}
            />
          ) : null}
          {/* 服务窗（原则 11）：揭示是被 deadline 逼出来的时，绝不静默——画布已交还，同时说清
              哪一步没走通、终端此刻可用、怎么恢复完整滚动历史。判据是这个 Run 还能不能干活，
              判定全在 lib/terminal-reveal.ts，这里只渲染结果。没有告示就连容器都不挂，
              否则一个空壳会盖在画布上吃掉指针事件。 */}
          <TerminalServiceNotices scope={noticeScope} visible={visible} available={!hydrating}
            {...(resumeFeedback ? { resumeFeedback } : {})}
            reveal={revealNotice} replayGeometry={replayGeometryNotice}
            viewportSync={viewportSyncNotice} continuation={continuationNotice}
            causes={{
              sessionRefresh: sessionRefreshFailure ? errorIdentity(sessionRefreshFailure) : '',
              attachment: JSON.stringify([attachmentFailure?.step, attachmentFailure ? errorIdentity(attachmentFailure.message) : null]),
              writeObservation: JSON.stringify([writeObservationFailure?.scope, writeObservationFailure?.step,
                writeObservationFailure ? errorIdentity(writeObservationFailure.message) : null]),
              sessionObservation: JSON.stringify([session.kind === 'agent' ? session.terminalCapability?.reason : null,
                session.kind === 'agent' ? session.terminalOutputChannel?.reason : null,
                session.status.state === 'disconnected' ? session.status.detail : null, nativeSessionServiceCause(session, nativeService)]),
              hookIngress: session.kind === 'agent' ? JSON.stringify([session.hookIngressObservation?.phase, session.hookIngressObservation?.code, session.hookIngressObservation?.message]) : '',
              hookDelivery: session.kind === 'agent' ? JSON.stringify([session.hookDeliveryObservation?.since, session.hookDeliveryObservation?.accepted, session.hookDeliveryObservation?.code, session.hookDeliveryObservation?.reason]) : '',
              reveal: 'restoration-deadline', replayGeometry: 'retained-size-unknown', viewportSync: 'viewport-sync-failed',
              continuation: JSON.stringify([continuationAbsence?.type, continuationAbsence?.reason])
            }}
            sessionRefresh={sessionRefreshNotice} attachment={attachmentNotice} writeObservation={writeObservationNotice} sessionObservation={sessionObservationNotice} hookIngress={hookIngressNotice} hookDelivery={hookDeliveryNotice}
            refreshingObservation={refreshingObservation}
            connectionObservations={connectionObservations}
            storageControl={session.control} continuationReason={continuationAbsence?.reason}
            onRefreshObservation={() => void refreshObservationRef.current?.()}
            historyNotice={historyNotice}
            {...(historyRead && historyNotice?.id === 'history-read' ? {
              historyRead, onHistoryAction: (action: 'read' | 'close') => historyAction.current?.(action)
            } : {})}
            historyContent={historyNotice?.id === 'history-gap' ? <TerminalReplayGapNotice
              scope={noticeScope} visible={visible} embedded canRedraw={canControlRun && !readOnly}
              onRedraw={redrawCurrentScreen} /> : historyNotice ? <ServiceWindowNotice notice={historyNotice.notice} /> : null} />
          {searchOpen ? (
            <div className="terminal-search" role="search">
              <ThemeActionSearchIcon size={13} />
              <TextInput
                ref={searchInputRef}
                value={searchQuery}
                placeholder="Find"
                aria-label="Find in terminal"
                onChange={(event) => {
                  setSearchQuery(event.target.value)
                  searchWith(event.target.value, searchToggles)
                }}
                onKeyDown={(event) => {
                  if (isImeOwnedKeyboardEvent(event)) return
                  if (event.key === 'Enter') searchWith(searchQuery, searchToggles, event.shiftKey)
                  if (event.key === 'Escape') closeSearch()
                }}
              />
              {/* 「3 of 47」。位置在输入框与上下箭头**之间**：它回答的是"我现在在第几个、一共几个"，
                  而那两个箭头就是拿它导航的，读起来是一句连贯的话。这里也常驻 live region 而不是
                  条件插入——理由同下面的 notice。空文案时收起来，搜索条恢复成原来的宽度。 */}
              <span className="terminal-search__count" role="status" hidden={!searchCount}>
                {searchCount ?? ''}
              </span>
              <button type="button" title="Previous match" onClick={() => searchWith(searchQuery, searchToggles, true)}><ThemeNavigationUpIcon size={13} /></button>
              <button type="button" title="Next match" onClick={() => searchWith(searchQuery, searchToggles)}><ThemeNavigationDownIcon size={13} /></button>
              {/* 三个开关。能力本来就在 addon 里，这里只是把它露出来。翻转后**立刻按新条件重搜**
                  ——留着上一次的结果会让开关看起来没生效，那比没有开关更糟。
                  aria-pressed 而非颜色单独承载状态：色觉差异下仍读得出哪个开着。 */}
              {SEARCH_TOGGLES.map(({ key, label, icon }) => (
                <button
                  key={key}
                  type="button"
                  className="terminal-search__toggle"
                  title={label}
                  aria-label={label}
                  aria-pressed={searchToggles[key]}
                  data-active={searchToggles[key] ? '' : undefined}
                  onClick={() => {
                    const next = toggleTerminalSearch(searchToggles, key)
                    setSearchToggles(next)
                    searchWith(searchQuery, next)
                  }}
                ><SemanticIcon name={icon} size={13} /></button>
              ))}
              <button type="button" title="Close find" onClick={closeSearch}><ThemeActionCloseIcon size={13} /></button>
              {/* live region **常驻**，只换里面的文字。读屏软件播报的是已存在区域内的**内容变化**；
                  连同区域一起插进来的文字，好几款读屏都不会念——那等于这句话只对看得见的人说。
                  没话说时用 hidden 收起来，区域还在，但不占位、不画那层玻璃背景。 */}
              <span className="terminal-search__notice" role="status" hidden={!searchNotice}>
                {searchNotice ?? ''}
              </span>
            </div>
          ) : null}
        </div>
      </TerminalContextMenu>
      <OpenDestinationPopover
        request={linkRequest}
        canSplit={Boolean(linkRequest?.origin.tabId && linkRequest.origin.regionId)}
        onDismiss={(requestId) => {
          setLinkRequest((current) => {
            const next = dismissTerminalLinkRequest(current, requestId)
            if (linkRequestRef.current?.id === requestId) linkRequestRef.current = next
            return next
          })
        }}
        onSelect={(destination) => {
          const request = linkRequest
          if (!request || linkRequestRef.current?.id !== request.id) return
          linkRequestRef.current = null
          setLinkRequest((current) => dismissTerminalLinkRequest(current, request.id))
          void useAppStore.getState().openHttpLink(request.origin, request.url, destination, request.presentation).catch(reportError)
        }}
      />
    </Fragment>
  )
}

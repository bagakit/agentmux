import { createRendererMeshNetwork } from './mesh-network-client'
import { createRendererSourceFiles } from './source-files-api'
import { createRendererSpaceMount } from './space-mount-api'
import { createRendererNodePublishing } from './node-publishing-client'
import { createPreviewWorkbenchClose } from './preview-workbench-close'
import { createRendererHostRoutes } from './host-routes-client'
import { sideQuestionDraftKey, type SavedSideQuestionDraft } from '../../../shared/side-question-draft'
import { attentionQuestionDraftAddress } from '../../../shared/attention-question-draft'
import { createRendererSessionRecovery } from './session-recovery-api'
import { SCREENSHOT_SHORTCUT, SCREENSHOT_SHORTCUT_ALTERNATE, screenshotShortcutAccelerator } from '../../../shared/screenshot-shortcut'
import { createConversationReadApi } from './conversation-read-api'
import { unwrapSessionObservationResult } from '../../../shared/session-observation-result'
import { unwrapSessionStopReply } from '../../../shared/session-stop-result'
import { createToolkitConfigurationApi } from './toolkit-configuration-api'
import { conversationRevision } from '@agentmux/core/conversation'
import { createConversationLandmarksApi } from './conversation-landmarks-api'
import { createRendererNotebookObservation } from './notebook-observation-api'
import { serializeThemeFile } from '@agentmux/client-ui/theme'
import { mintObjectId } from '@agentmux/core/object-id'
import { browserProfileCreationCanonical, type BrowserProfileCreationInspection } from '@agentmux/core/control'
import { deriveAgentSessionId } from '@agentmux/core/agent-session-id'
import { unwrapSessionInputWriteResult, unwrapSessionInputOperationResult } from '../../../shared/session-input-result'
import { applyNotebookChange, emptyNotebookState, type NotebookObservation } from '@agentmux/core/notebook-catalog'
import type {
  AgentExecutorConfig,
  AgentTimelineSnapshot,
  AgentMuxDesktopApi,
  ScheduleWrite,
  AgentMuxPreloadApi,
  AppConfig,
  BrowserEvent,
  BrowserProfileImportSourceSummary,
  BrowserProfileClearSiteApproval,
  BrowserProfileDeleteApproval,
  BrowserProfileSite,
  BrowserProfileSummary,
  BrowserProfileList,
  BrowserSnapshot,
  BrowserViewport,
  RuntimeEvent,
  RuntimeSnapshot,
  SessionControl,
  SessionReplayResult,
  SessionSnapshot,
  SessionHistorySourcesObservation,
  ProviderCatalogObservation,
  WorkspaceBranchRecord
} from '../../../shared/contracts'
import { CONFIG_VERSION } from '../../../shared/contracts'
import { cloneBrowserViewport, isBrowserViewport } from '../../../shared/browser-viewport'
import { DEFAULT_BROWSER_ZOOM_FACTOR, steppedBrowserZoom } from '../../../shared/browser-zoom'
import { applyConfigEdit } from '../../../shared/config-edit'
import type { AgentCatalogEntry, AgentSessionHistoryDescriptor } from '@agentmux/core'
import type { DesktopControlRequest, DesktopControlResult } from '../../../shared/contracts'
import { applyAppLinkForget } from '../../../shared/browser-settings'
import { resolveBrowserAddress } from '../../../shared/browser-address'
import type { Demand, DemandDecision } from '@agentmux/demand'
import { BUILT_IN_AGENT_PROVIDER_IDS, builtInAgentProviderLabel } from '@agentmux/core/provider-id'
import { describeLaunchOptions } from '@agentmux/core/launch-option'
import { LAUNCH_OPTIONS_BY_PROVIDER_ID } from '@agentmux/core/provider-launch-options'
import { createRendererControlApi } from './control-api'
import { createRendererSessionEvents } from './session-events'
import { createRendererHistoryObservation } from './history-observation'
import { createRendererSearchRead } from './search-read'
import { unwrapBrowserRunResult } from '../../../shared/browser-run-result'
import { BROWSER_PROFILE_RESULT_METHODS, ipcResult, unwrapIpcResult, unwrapIpcResultMethods } from '../../../shared/ipc-result'
import { createRendererHistoryRead, createRendererUsageRead, createRendererRecordInspect, createRendererRecordDelete } from './history-read'
import { createRendererHostObservation, createRendererHostAgentResources } from './host-observation'
import {
  DEFAULT_TOPIC_WIKI,
  MOTE_SOUL_PATH,
  DEFAULT_MOTE_SOUL,
  SCRATCH_WORKSPACE_ID,
  SCRATCH_TOPIC_WIKI_PATH,
  SCRATCH_TOPIC_TITLE_MAX_LENGTH,
  scratchTopicDirectoryName,
  scratchTopicIdFromDirectoryName,
  scratchWorkspaceFilePath
} from '@agentmux/host/mote-model'
import { bookmarkKindForPath, isBinaryContent, parseBookmarkUrl } from '../../../shared/bookmark-file'
import { normalizeBrowserProfileNetwork } from '../../../shared/browser-profile-network'

const configListeners = new Set<(config: AppConfig) => void>()
const now = Date.now()
const MOCK_SCREENSHOT_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+3fVbWQAAAABJRU5ErkJggg=='
// Typed against the core contract, not a free-floating literal: the annotation makes tsc reject any
// shape that diverges from `AgentCapabilities` — a field the core type dropped (the old `hookEvents` /
// `acp` mirrors of `hookStrategy.kind` / `acpStrategy.kind`, both deleted as zero-consumer) can no
// longer linger here, and a re-added one would have to earn a place in the core type first. Same
// discipline as the launch-option lines below, which annotate against `AgentCatalogEntry['launchOptions']`
// so the preview projects the core contract rather than hand-copying a shape that can drift out of it.
const mockStructuredCapabilities: AgentCatalogEntry['capabilities'] = {
  terminal: true,
  timeline: 'complete-events',
  permission: 'observe',
  providerResume: true,
  replyCorrelation: 'none'
}
// The browser-only preview projects the SAME SSOT launch-option declarations the real core catalog
// projects — through describeLaunchOptions, exactly as defineAgentProvider does — so the preview can never
// hand-copy a diverging catalog. Imported from @agentmux/core/launch-option, the node-free module (it pulls
// only ./errors.js and ./types.js), so no Node built-in reaches the browser bundle.
//
// The preview projects one Executor and one catalog entry PER built-in Provider id — derived from the same
// node-free SSOT the identity type is built on (BUILT_IN_AGENT_PROVIDER_IDS), never a hand-copied subset.
// Core's real catalog() would give richer per-Provider fields but it drags node:path / node:crypto into the
// browser bundle, so the preview cannot import it; deriving from the id list keeps every Provider visible
// without pulling Node in.
//
// Labels come from builtInAgentProviderLabel in that same node-free module, which provider-conformance.test.ts
// pins per-id against each catalog's own label. This line used to be
// `id.charAt(0).toUpperCase() + id.slice(1)` — an algorithm, and it got 2 of 13 wrong: `traex → Traex`
// (真值 TraeX) and `opencode → Opencode` (真值 OpenCode). Nothing caught it because the only label guard
// asserted `agentProviderLabel(id) !== id`, which `Traex` also satisfies — the criterion was one notch
// coarser than the defect, so the 11 that happened to match were enough to keep it green.
//
// Launch options come from LAUNCH_OPTIONS_BY_PROVIDER_ID, the reverse lookup in that same node-free module,
// so every Provider that declares options gets its control here. This used to read
// `id === 'codex' ? … : id === 'claude' ? … : []` under a comment claiming those two were the only
// declarations exported node-free — which was never true. All eight live in that one module, so six
// Providers' controls (plus grok's posture selector) were silently missing from the preview while the
// comment vouched for the gap as honest absence. An id absent from the map declares nothing, which is the
// real answer for pi/kimi/droid/copilot; core's own catalog is what keeps the map from drifting
// (agent-provider.test.ts asserts it per Provider, both directions).
const mockProviderLaunchOptions = (id: string): AgentCatalogEntry['launchOptions'] => {
  const declarations = LAUNCH_OPTIONS_BY_PROVIDER_ID[id]
  return declarations ? describeLaunchOptions(declarations) : []
}
const mockExecutors: Record<string, AgentExecutorConfig> = Object.fromEntries(
  BUILT_IN_AGENT_PROVIDER_IDS.map((id) => [
    id,
    { label: builtInAgentProviderLabel(id), providerId: id, command: id, args: [], env: {}, injectAgentMuxGuide: true }
  ])
)
/** The demo project lives at an absolute preview path: Space identity accepts only absolute durable directories. */
export const PREVIEW_WORKSPACE_PATH = new URL("home/preview/agentmux", new URL('/', new URL(import.meta.url))).pathname
let mockConfig: AppConfig = {
  version: CONFIG_VERSION,
  hosts: [
    { id: 'local', kind: 'local', label: 'This Computer' },
    {
      id: 'studio',
      kind: 'ssh',
      label: 'Studio Box',
      hostname: 'studio.example.com',
      user: 'river'
    }
  ],
  executors: mockExecutors,
  workspaces: [
    { id: 'workspace-demo', name: 'agentmux', hostId: 'local', path: PREVIEW_WORKSPACE_PATH, kind: 'folder' },
    { id: 'workspace-remote', name: 'render-lab', hostId: 'studio', path: new URL("srv/render-lab", new URL('/', new URL(import.meta.url))).pathname, kind: 'worktree', branch: 'feat/materials' }
  ],
  appearance: { terminalTheme: 'graphite' },
  browser: {
    toolbar: {
      selectElement: true,
      screenshot: true,
      devTools: true,
      viewport: true,
      saveBookmark: true,
      more: true
    }
  }
}

let mockFiles = new Map<string, string | null>([
  ['README.md', '# README.md\n\nAgentMux workspace document.\n'],
  ['package.json', '{\n  "name": "agentmux"\n}\n'],
  ['packages', null],
  ['packages/core', null],
  ['packages/core/src', null],
  ['packages/core/src/runtime.ts', "export class AgentMuxRuntime {\n  // One owner for every agent session.\n}\n"],
  ['packages/core/src/agent-provider.ts', 'export type AgentProvider = {}\n'],
  ['apps', null],
  ['apps/desktop', null],
  ['apps/desktop/src', null],
  ['apps/desktop/src/renderer', null],
  ['apps/desktop/src/renderer/src', null],
  ['apps/desktop/src/renderer/src/App.tsx', 'export function App() { return null }\n'],
  ['docs', null]
])
const mockWikiEnabled = new Map<string, boolean>()
let mockRevisionSequence = 0
let mockFileRevisions = new Map<string, string>(
  [...mockFiles.entries()].flatMap(([path, content]) =>
    typeof content === 'string' ? [[path, `mock:${++mockRevisionSequence}`] as const] : []
  )
)
const mockObservedFiles = new Set<string>()
const mockFileInvalidationListeners = new Set<Parameters<AgentMuxDesktopApi['files']['onInvalidated']>[0]>()

function invalidateMockFile(workspaceId: string, path: string): void {
  if (!mockObservedFiles.has(`${workspaceId}\0${path}`)) return
  for (const listener of mockFileInvalidationListeners) listener({ workspaceId, path })
}

function mockParent(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

function mockName(path: string): string {
  return path.split('/').at(-1) ?? path
}

const mockSessions: SessionSnapshot[] = [
  {
    id: 'session-codex',
    kind: 'agent',
    providerId: 'codex',
    executorId: 'codex',
    capabilities: mockStructuredCapabilities,
    hostId: 'local',
    workspacePath: PREVIEW_WORKSPACE_PATH,
    label: 'Codex · runtime core',
    createdAt: now - 12 * 60_000,
    updatedAt: now,
    agentSessionUpdatedAt: now,
    promptSubmissionPredecessor: null,
    processState: 'running',
    status: { state: 'working', source: 'native-hook', observedAt: now, detail: 'PreToolUse' },
    latestOutputBytes: 0,
    control: {
      kind: 'agent',
      hostId: 'local',
      agentSessionId: 'session-codex',
      run: { runId: 'run-codex' }
    }
  },
  {
    id: 'session-claude',
    kind: 'agent',
    providerId: 'claude',
    executorId: 'claude',
    capabilities: mockStructuredCapabilities,
    hostId: 'studio',
    workspacePath: new URL("srv/render-lab", new URL('/', new URL(import.meta.url))).pathname,
    label: 'Claude · material audit',
    createdAt: now - 38 * 60_000,
    updatedAt: now - 20_000,
    agentSessionUpdatedAt: now - 20_000,
    promptSubmissionPredecessor: null,
    processState: 'interrupted',
    status: { state: 'error', source: 'run-process', observedAt: now - 20_000, detail: 'SSH connection to Studio Box is unavailable.' },
    latestOutputBytes: 0,
    control: {
      kind: 'agent',
      hostId: 'studio',
      agentSessionId: 'session-claude',
      run: { runId: 'run-claude' }
    }
  }
]

const mockAttachmentControls = new Map<string, SessionControl>()
const mockOutput = new Map<string, string>([
  ['session-codex', '\u001b[1;36mAgentMux core\u001b[0m\r\n\r\n✓ Run attached\r\n✓ local Provider ready\r\n\r\nEditing packages/core/src/runtime.ts\r\nRunning pnpm test…\r\n'],
  ['session-claude', 'Claude Code\r\n\r\nI need permission to run the material snapshot suite.\r\n']
])

function mockRetainedReplay(control: SessionControl, afterByte: number, throughByte?: number): SessionReplayResult {
  const sessionId = control.kind === 'agent' ? control.agentSessionId : control.runId
  const bytes = new TextEncoder().encode(mockOutput.get(sessionId) ?? '').subarray(0, throughByte)
  const startByte = Math.min(afterByte, bytes.length)
  return {
    replay: startByte < bytes.length ? [{ type: 'data', runId: control.run.runId,
      startByte, endByte: bytes.length, dataBytes: bytes.subarray(startByte) }] : [],
    gap: null
  }
}

const mockControlListeners = new Set<(
  request: DesktopControlRequest,
  signal: AbortSignal
) => DesktopControlResult | Promise<DesktopControlResult>>()

const mockTimelines: Record<string, AgentTimelineSnapshot> = {
  'session-codex': {
    agentSessionId: 'session-codex',
    revision: 3,
    items: [
      {
        id: 'a1',
        agentSessionId: 'session-codex',
        kind: 'user_message',
        status: 'complete',
        source: 'user',
        createdAt: now - 11 * 60_000,
        updatedAt: now - 11 * 60_000,
        title: 'Prompt',
        content: 'Make the Run adapter observable without coupling it to Electron.'
      },
      {
        id: 'a2',
        agentSessionId: 'session-codex',
        kind: 'tool_call',
        status: 'complete',
        source: 'native-hook',
        createdAt: now - 4 * 60_000,
        updatedAt: now - 4 * 60_000,
        title: 'Edit',
        toolName: 'Edit',
        toolInput: 'packages/core/src/runtime.ts'
      },
      {
        id: 'a3',
        agentSessionId: 'session-codex',
        kind: 'assistant_message',
        status: 'complete',
        source: 'native-hook',
        createdAt: now - 50_000,
        updatedAt: now - 50_000,
        title: 'Assistant response',
        content: 'The runtime now emits typed session, status, terminal, and activity events from one owner.'
      }
    ]
  },
  'session-claude': {
    agentSessionId: 'session-claude',
    revision: 1,
    items: [
      {
        id: 'b1',
        agentSessionId: 'session-claude',
        kind: 'permission',
        status: 'complete',
        source: 'native-hook',
        createdAt: now - 20_000,
        updatedAt: now - 20_000,
        title: 'Bash permission',
        toolName: 'Bash',
        toolInput: 'pnpm test:visual'
      }
    ]
  }
}

/** The web preview owns this declared demo source; it is never a real Core receipt. */
function initializePreviewTimeline(timeline: AgentTimelineSnapshot): AgentTimelineSnapshot {
  timeline.sourceHostId = 'local'
  timeline.stream = { epoch: `web-preview:${timeline.agentSessionId}`, sequence: timeline.revision, revision: timeline.revision,
    origin: 'beginning', gaps: [], positions: timeline.items.map((item, index) => ({ id: item.id,
      firstSequence: index + 1, sequence: index + 1, revision: conversationRevision(item) })) }
  return timeline
}
Object.values(mockTimelines).forEach(initializePreviewTimeline)

let mockSnapshot: RuntimeSnapshot = {
  sessions: mockSessions,
  recoveryCandidates: []
}
const sessionListeners = new Set<(event: RuntimeEvent) => void>()
const mockSessionEvents = createRendererSessionEvents((listener) => {
  sessionListeners.add(listener)
  return () => { sessionListeners.delete(listener) }
})
const browserListeners = new Set<(event: BrowserEvent) => void>()
const windowResizeListeners = new Set<(event: { active: boolean }) => void>()
const mockBrowsers = new Map<string, BrowserSnapshot>()
const mockDemands = new Map<string, Demand>()
const mockDefaultBrowserProfile: BrowserProfileSummary = {
  revision: 'preview:default',
  id: '11111111-1111-4111-8111-111111111111',
  label: 'Default',
  createdAt: now,
  isDefault: true,
  source: null
}
let mockBrowserProfiles: BrowserProfileSummary[] = [mockDefaultBrowserProfile]
const mockBrowserProfileCreations = new Map<string, BrowserProfileCreationInspection>()
// Preview-only proxy sign-ins, user names only, exactly what the real Main hands back.
const mockProxySignIns = new Map<string, string>()
// Preview-only sites with sign-ins per Profile, so the clear flow can be seen without a real session.
const mockBrowserProfileSites = new Map<string, BrowserProfileSite[]>([[mockDefaultBrowserProfile.id, [
  { site: 'github.com', cookies: 14 }, { site: 'figma.com', cookies: 9 }, { site: 'example.com', cookies: 2 }]]])
let mockBrowserProfileRevision = 0
const mockBrowserProfileListeners = new Set<(list: BrowserProfileList) => void>()
function publishMockBrowserProfiles(): void {
  mockBrowserProfileRevision += 1
  const list = { revision: mockBrowserProfileRevision, sequence: mockBrowserProfileRevision, profiles: structuredClone(mockBrowserProfiles), folders: [], views: [] }
  mockBrowserProfileListeners.forEach((listener) => listener(structuredClone(list)))
}
let mockBrowserImportSources: BrowserProfileImportSourceSummary[] = []

function requireMockBrowser(id: string): BrowserSnapshot {
  const browser = mockBrowsers.get(id)
  if (!browser) throw new Error(`Unknown browser: ${id}`)
  return browser
}

function publishMockBrowser(browser: BrowserSnapshot): void {
  mockBrowsers.set(browser.id, browser)
  browserListeners.forEach(listener => listener({ type: 'updated', browser: structuredClone(browser) }))
}

let mockSpatialState:import('@agentmux/core/spatial-graph').AgentMuxSpatialState|null=null
const mockSpatialListeners=new Set<(state:import('@agentmux/core/spatial-graph').AgentMuxSpatialState)=>void>()
let mockNotebookState = emptyNotebookState()
const mockNotebookListeners = new Set<(event: NotebookObservation) => void>()
async function mockProviderCatalog(options: { observation: true }): Promise<ProviderCatalogObservation>
async function mockProviderCatalog(): Promise<AgentCatalogEntry[]>
async function mockProviderCatalog(options?: { observation: true }): Promise<AgentCatalogEntry[] | ProviderCatalogObservation> {
  const catalog = BUILT_IN_AGENT_PROVIDER_IDS.map((id): AgentCatalogEntry => ({
    id, label: builtInAgentProviderLabel(id), executable: id, expectedProcess: id,
    promptDelivery: 'positional-argv', readySignal: { kind: 'foreground-process', expectedProcess: id },
    hookStrategy: { kind: 'native', installation: 'explicit-managed' }, resumeStrategy: { kind: 'provider-native', locator: 'session-id' },
    acpStrategy: { kind: 'none' }, capabilities: mockStructuredCapabilities, launchOptions: mockProviderLaunchOptions(id)
  }))
  return options?.observation ? { catalog, catalogsByHost: Object.fromEntries(mockConfig.hosts.map(host => [host.id, catalog])), warnings: [] } : catalog
}
async function mockHistorySources(options: { observation: true; hostId?: string }): Promise<SessionHistorySourcesObservation>
async function mockHistorySources(): Promise<AgentSessionHistoryDescriptor[]>
async function mockHistorySources(options?: { observation: true; hostId?: string }): Promise<AgentSessionHistoryDescriptor[] | SessionHistorySourcesObservation> {
  const sources = mockSnapshot.sessions
    .filter(session => session.kind === 'agent')
    .filter(session => options?.hostId === undefined || options.hostId === session.hostId)
    .map(session => ({
      agentSessionId: session.id, hostId: session.hostId, state: 'active' as const,
      history: { providerId: session.providerId!, executorId: session.executorId!, workspacePath: session.workspacePath, createdAt: session.createdAt }
    }))
  return options?.observation ? { sources, warnings: [] } : sources
}

let previewSourceSetupDraft: import('../../../shared/source-setup-draft').SavedSourceSetupDraft | null = null
const previewKnowledgeDrafts = new Map<string, import('../../../shared/topic-knowledge-draft').SavedKnowledgeDraft>()
const previewSideQuestionDrafts = new Map<string, SavedSideQuestionDraft>()
const previewAttentionQuestionDrafts = new Map<string, Map<string, import('@agentmux/core').AgentMuxQuestionAnswer[]>>()
const mockApi: AgentMuxDesktopApi = {
  sourceFiles: { resolve: async () => ({ status: 'unconfirmed', issue: { code: 'SOURCE_FILES_UNAVAILABLE', message: 'The original Source Files owner is unavailable in this preview. Existing buffers are retained.' } }), call: async () => { throw new Error('The original Source Files owner is unavailable.') }, watch: async () => { throw new Error('The original Source Files observer is unavailable.') } },
  clientIncidents: { open: async () => null, report: async () => ({ accepted: false }) },
  conversation: {
    atSource: () => mockApi.conversation,
    readAgentConversation: async () => { throw new Error('Open Desktop to read the original conversation.') },
    readConversationChanges: async () => { throw new Error('Open Desktop to read original conversation changes.') },
    observeConversation: async () => { throw new Error('Open Desktop to observe the original conversation.') },
    releaseConversationView: async () => { throw new Error('Open Desktop to release the original reading view.') }
  },
  executeRendererCache: () => { throw new Error('Open Desktop to access the original Renderer platform cache.') },
  waitForTerminalBatch: async () => {},
  performance: {
    storage: async () => { throw new Error('Open Desktop to measure local storage.') },
    inspectCache: async () => { throw new Error('Open Desktop to inspect the original Renderer platform cache.') },
    reclaimCache: async () => { throw new Error('Open Desktop to reclaim the original Renderer platform cache.') },
    captureHeapSnapshot: async () => { throw new Error('Open Desktop to explicitly capture native heap material.') },
    inspectHeapSnapshot: async () => { throw new Error('Open Desktop to inspect original heap material.') },
    saveHeapSnapshot: async () => { throw new Error('Open Desktop to save the original heap file.') },
    revealHeapSnapshot: async () => { throw new Error('Open Desktop to reveal the original heap file.') },
    openHeapDevTools: async () => { throw new Error('Open Desktop to use DevTools Memory.') },
    inspectAnimations: async () => { throw new Error('Open Desktop to inspect the original Renderer animations.') },
    captureAllocations: async () => { throw new Error('Open Desktop to sample original Renderer allocations.') },
    captureScene: async () => { throw new Error('Open Desktop to capture the original Renderer scene.') },
    inspectScene: async () => ({ status: 'absent', scene: null, issue: null }),
    captureProfile: async () => { throw new Error('Open Desktop to sample the original Renderer.') },
    captureTrace: async () => { throw new Error('Open Desktop to trace the original Renderer.') }
  },
  landmarks: {
    list: async () => { throw new Error('The original reading-point owner is unavailable in web preview. Open Desktop to read your saved points.') },
    apply: async () => { throw new Error('The original reading-point owner is unavailable in web preview. Your name and original save intent are retained.') }
  },
  search: { query: async () => { throw new Error('Open Desktop to query the original global search owner.') } },
  readRendererMemory: () => ({ process: { pid: null, creationTime: null }, memory: { sampledAt: Date.now(),
    scope: 'renderer-v8-isolate', heap: null, unavailable: 'Renderer process observation requires the desktop app.' } }),
  capsuleReplies: { confirm: async () => { throw Object.assign(new Error('Confirm Capsule answers in the original Desktop App. This preview did not submit input.'), { code: 'CONTROL_UNAVAILABLE' }) } },
  capsules: { call: async () => { throw Object.assign(new Error('Capsule requires its original Desktop Host. Pages and operations are retained; this preview did not perform the request.'), { code: 'CONTROL_UNAVAILABLE' }) } },
  capsulePages: { call: async () => { throw Object.assign(new Error('The original Capsule Browser requires Desktop. Its page and drafts are retained.'), { code: 'CONTROL_UNAVAILABLE' }) } },
  agentLearning: {
    call: async () => { throw Object.assign(new Error('Learning requires its original Host. The source, draft and operation are retained.'), { code: 'CONTROL_UNAVAILABLE' }) },
    confirm: async () => { throw Object.assign(new Error('Learning confirmation requires the actual trusted App action. No task was delivered.'), { code: 'CONTROL_UNAVAILABLE' }) }
  },
  capsuleRuntime: { call: async () => { throw Object.assign(new Error('Capsule runtime management requires its original Core owner. This preview did not start or stop a service.'), { code: 'CONTROL_UNAVAILABLE' }) } },
  notesStorage: { inspect: async () => ({ directory: new URL("preview/notes", new URL('/', new URL(import.meta.url))).pathname, catalogPath: new URL("preview/notes/notebooks.json", new URL('/', new URL(import.meta.url))).pathname, resourceChanges: [], directoryChanges: [], operation: null, coverage: { resourceChanges: 'retained-committed-operations', directoryChanges: 'retained-committed-operations', conversionIssues: 'latest-directory-observation' } }), change: async () => { throw new Error('Change the Notes directory in Desktop Settings. Your preview is retained.') }, onChange: () => () => {} },
  moteChat: { call: async () => { throw new Error('Open Desktop to configure this Mote’s private chat or inspect its original history.') } },
  moteConnections: { call: async () => { throw new Error('Open Desktop to read or continue the original Mote bot setup. Your request and current bot are retained.') } },
  automation: {
    call: async () => { throw new Error('请在 Desktop 中管理自动化事件。') },
    workspace: async () => { throw new Error('Open Automation in Desktop to manage arrangements.') }
  },
  userContext: {
    onChange: () => () => {},
    configureAccount: async () => { throw new Error('Open Desktop on the original Host to connect an account.') },
    openDefaultFolder: async () => { throw new Error('Open Desktop to view this Host’s default folder.') },
    call: async () => { throw new Error('Open AgentMux Desktop to manage Human Context.') }
  },
  moteGroup: { call: async () => { throw new Error('请在 Desktop 中连接原群聊来源。') } },
  moteDialogue: { inspectSetup: async () => { throw new Error('Open Desktop to inspect the original Main setup.') }, advanceSetup: async () => { throw new Error('Open Desktop to continue the original Main setup.') }, read: async () => { throw new Error('Mote conversation sources are not connected in this preview. Original conversations and input remain available.') },
    submitInput: async () => { throw new Error('请打开 Desktop 发送主对话消息。') },
    inspectInput: async () => { throw new Error('请打开 Desktop 核对原消息。') },
    ensureRecovery: async () => { throw new Error('Open Desktop to restore this original main Session. Its history and draft are retained.') },
    inspectRecovery: async () => { throw new Error('Open Desktop to inspect this original recovery operation.') },
    link: async () => { throw new Error('Open Desktop to associate this original Main source. Existing conversations remain available.') },
    handson: {
      open: async () => { throw new Error('Open Desktop to start or continue the original Handson Thread.') },
      list: async () => { throw new Error('The original Handson Thread reader is unavailable in this preview.') },
      origins: async () => { throw new Error('The original Handson associations are unavailable in this preview.') }
    } },
  motePreferences: {
    read: async () => { throw new Error('Open Desktop to read the original Mote preferences. Existing choices and work remain available.') },
    save: async () => { throw new Error('Open Desktop to save through the original Mote Files owner. Your draft and request are retained.') }
  },
  moteAvatars: {
    list: async () => { throw new Error('Open Desktop to read this Host’s avatar series.') },
    preview: async () => { throw new Error('Open Desktop to prepare this original avatar source.') },
    createSeries: async () => { throw new Error('Open Desktop to create a collection in this Host’s avatar folder. Your current draft is retained.') },
    revealSeries: async () => { throw new Error('Open Desktop to request opening this Host’s avatar folder. Created files are retained.') },
    read: async () => { throw new Error('Open Desktop to read the original saved avatar.') },
    save: async () => { throw new Error('Open Desktop to save through its original avatar owner. Your draft is retained.') }
  },
  agentPromotions: { call: async () => { throw new Error('The original Agent promotion owner is unavailable in the web preview. Open the Desktop to inspect or continue promotion.') } },
  topics: { call: async () => { throw new Error('The original Topic filesystem owner is unavailable in the web preview. Open the Desktop to read or save Topic content.') } },
  notebooks: {
    resolve: async () => { throw new Error('The original Host Note resolver is unavailable in web preview. Your query and editing remain available; retry after reconnecting.') },
    graph: async () => { throw new Error('The original Host Note graph reader is unavailable in web preview. Open Desktop or retry this same observation after reconnecting.') },
    content: async () => { throw new Error('The original Host Note reader is unavailable in web preview. Original content is retained; reconnect the Host before retrying.') },
    actor: async () => ({ kind: 'user', id: 'web-preview-user' }),
    read: async () => structuredClone(mockNotebookState),
    readLibrary: async () => ({ libraryId: null, state: structuredClone(mockNotebookState) }),
    inspectCopyOperation: async () => null,
    apply: async input => {
      mockNotebookState = applyNotebookChange(mockNotebookState, input, { kind: 'user', id: 'web-preview-user' }, Date.now())
      for (const listener of mockNotebookListeners) listener({ state: structuredClone(mockNotebookState) })
      return structuredClone(mockNotebookState)
    },
    onChange: listener => { mockNotebookListeners.add(listener); return () => mockNotebookListeners.delete(listener) }
  },
  git: {
    worktrees: async input => ({ kind: 'unavailable', ...input.expectedResource, checkedAt: Date.now(),
      directories: [{ path: input.expectedResource.workspacePath, kind: 'unavailable', reason: 'Directory observation requires the desktop Host.' }],
      reason: 'Git worktree observation requires the desktop Host. Existing Zones remain available.' }),
    projectIdentity: async (workspaceId) => {
      const workspace = mockConfig.workspaces.find(item => item.id === workspaceId)
      if (!workspace) throw new Error(`Unknown workspace: ${workspaceId}`)
      return { kind: 'unavailable', hostId: workspace.hostId, workspacePath: workspace.path,
        reason: 'Git repository sources cannot be observed in the web preview.' }
    }
  },
  spatial:{owner:async()=>{throw new Error('The original spatial Core identity is unavailable in this web preview.')},inspectOperation:async()=>{throw new Error('Inspect the original spatial operation in the Desktop with its original Core owner.')},ensureLink:async()=>{throw new Error('Public Mote addresses require the original Core spatial owner.')},openAgent:async()=>{throw new Error('Agent creation requires the original semantic Host.')},read:async()=>structuredClone(mockSpatialState),commit:async input=>{
    if((mockSpatialState?.revision??0)!==input.expectedRevision) throw Object.assign(new Error('Spatial state changed.'), { code: 'SPATIAL_STATE_CONFLICT' })
    mockSpatialState={schemaVersion:1,revision:input.expectedRevision+1,graph:structuredClone(input.graph)}
    for(const listener of mockSpatialListeners)listener(structuredClone(mockSpatialState));return structuredClone(mockSpatialState)
  },renameLabel:async()=>{throw new Error('Display name persistence requires the real spatial owner.')},
    retainLabels:async()=>{if(!mockSpatialState)throw new Error('Spatial owner is unavailable.');return structuredClone(mockSpatialState)},
    confirmNameCommit:async()=>{throw new Error('Name disk confirmation requires the original durable owner.')},
    nameHistory:async()=>({records:[],nextCursor:null}),
    onChange:listener=>{mockSpatialListeners.add(listener);return ()=>{mockSpatialListeners.delete(listener)}}},
  config: {
    configureChannelHeader: async () => { throw new Error('Channel header changes require the original ConfigOwner.') },
    configureGoalsCommonActions: async () => { throw new Error('Common action changes require the original ConfigOwner.') },
    get: async () => structuredClone(mockConfig),
    save: async (config, expected) => {
      mockConfig = structuredClone(applyConfigEdit(mockConfig, expected, config))
      for (const listener of configListeners) listener(structuredClone(mockConfig))
      return structuredClone(mockConfig)
    },
    onChange: (listener) => {
      configListeners.add(listener)
      return () => configListeners.delete(listener)
    }
  },
  spaceMounts: { reading: async () => { throw new Error('The original conversation reader requires its connected Source Core. Its original identity and records are retained.') }, member: async () => { throw new Error('The original source-qualified member control requires the connected Desktop Host. Its Space, Session and input are retained.') }, call: async () => { throw new Error('Shared Spaces require their original authenticated Core. No local copy was substituted.') }, watch: async () => { throw new Error('The original Space observation transport is unavailable. Its mount and input are retained.') }, sessions: async () => { throw new Error('The original Space Session observation is unavailable. Its members and input are retained.') } },
  mesh: { call: async () => { throw new Error('Mesh network settings require the original connected Core. Your draft and existing work are retained.') } },
  nodePublishing: { deviceLocation: async () => null, readDevice: async () => null, call: async () => { throw new Error('Node publishing requires the original authenticated Desktop Host. Saved publication and existing work are retained.') }, owner: async () => { throw new Error('Node owner access requires the original authenticated Desktop Host. Original inputs and requests are retained.') } },
  hostRoutes: { call: async () => { throw new Error('Route settings require the original authenticated Desktop Host. Original routes and drafts are retained.') } },
  hosts: { recoveryActivity: async () => { throw new Error('The original Host recovery observation is unavailable.') }, configureTailcat: async () => { throw new Error('Incoming configuration requires its original Desktop owner and trusted user. Your connection draft is retained.') }, agentResources: async () => { throw new Error('Agent record measurements require the original Host. This preview does not invent counts.') }, prepareTailcatKey: async () => { throw new Error('Tailcat key preparation requires the original Desktop Host and an authenticated local user. Your connection draft is retained.') }, home: async () => { throw new Error('Device home requires its original authenticated Host. This preview does not invent home paths.') }, network: async () => { throw new Error('Network observation requires the original desktop Host. No network facts are simulated in this preview.') }, inspect: async () => { throw new Error('Runtime observation requires the original desktop Host. This preview does not simulate live Runtime facts.') }, check: async (host) => ({ input: structuredClone(host), outcome: host.kind === 'ssh' ? 'unsupported' : 'ready',
    detail: host.kind === 'ssh' ? 'Remote Runs are not yet supported.' : 'CtxMux 0.1.0 · protocol 17' }),
    creationTrust: async () => { throw new Error('Source trust requires the original desktop and target Host. This preview cannot read authorization.') },
    messageTrust: async () => { throw new Error('Message trust requires the original desktop and target Host. This preview cannot read authorization.') },
    trustMessageSource: async () => { throw new Error('Message approval requires a verified real user and the original target Core.') },
    trustCreationSource: async () => { throw new Error('Source trust requires explicit approval in the original desktop. This preview cannot grant authorization.') },
    installCheck: async () => { throw new Error('Remote Core installation requires the native desktop service. No install was attempted.') },
    install: async () => { throw new Error('Remote Core installation requires the native desktop service. No install was attempted.') },
    installInspect: async () => { throw new Error('Remote Core installation requires the native desktop service. No install was attempted.') },
    upgradeCheck: async () => { throw new Error('Remote Core maintenance requires the native desktop service. No remote operation was attempted.') },
    upgrade: async () => { throw new Error('Remote Core maintenance requires the native desktop service. No remote operation was attempted.') },
    upgradeInspect: async () => { throw new Error('Remote Core maintenance requires the native desktop service. No remote operation was attempted.') },
    upgradeReconnect: async () => { throw new Error('Remote Core maintenance requires the native desktop service. No remote operation was attempted.') }
  },
  applications: {
    call: async () => { throw new Error('Application access requires the original desktop service and configured application connectors. This preview cannot read or transfer authorization.') }
  },
  connections: {
    hostingTarget: async () => { throw new Error('The original connection Host requires the native application transport.') },
    onMetadataChanged: () => { throw new Error('Channel metadata observation requires the executing Desktop Host.') },
    call: async () => { throw new Error('External connection administration requires the executing Desktop Host.') },
    storeCredential: async () => { throw new Error('Secure credential storage requires the executing Desktop Host.') },
    identifyCredential: async () => { throw new Error('Secure credential checks require the executing Desktop Host.') },
    inspectCredential: async () => { throw new Error('Credential operation observation requires the executing Desktop Host.') }
  },
  deviceManagement: {
    link: async () => { throw new Error('Connection links require the original desktop Host.') },
    ls: async () => { throw new Error('Device state requires the original desktop Host. This preview cannot read authorization.') },
    revoke: async () => { throw new Error('Revoking a device requires confirmation on the original desktop.') }
  },
  goals: { execute: async () => { throw new Error('Goal operations require the original background Host.') },
    handoffDiscussion: async () => { throw new Error('Saved Goal discussions require their original Desktop and Core owners.') } },
  demands: {
    inputEpoch: async input => ({ runtimeId: input.agentReference.execution.runtimeId, inputEpoch: null }),
    delegation: async () => { throw new Error('Original delegation facts and collection require the Desktop Goal and Core owners.') },
    onObservationIssue: () => () => {},
    onChanged: () => () => {},
    inspectDispatch: async () => { throw new Error('Original Goal Start inspection requires its original background Host.') },
    reconcileDispatch: async () => { throw new Error('Original Goal reconciliation requires its original background Host.') },
    reconcilePmoCreation: async () => { throw new Error('PMO creation reconciliation requires its original background Host.') },
    reconcilePmoInput: async () => { throw new Error('PMO input reconciliation requires its original background Host.') },
    list: async () => [...mockDemands.values()].map(demand => structuredClone(demand))
  },
  workspaces: {
    projectBackups: async () => { throw new Error('Workface backups require the original Desktop host.') },
    migrateProjects: async () => { throw new Error('Project migration requires the original Desktop host.') },
    createZoneResource: async () => { throw new Error('Zone resource creation requires the Desktop host.') },
    appearance: async () => ({ kind: 'directory', icon: null }),
    chooseLocalFolder: async () => null,
    rebindLocalFolder: async () => null,
    checkLocalFolder: async () => ({ status: 'current' }),
    addFromFile: async (location, expected) => {
      if (location.kind === 'source') throw new Error('The original Source Files owner is unavailable in this preview.')
      const owner = mockConfig.workspaces.find(item => item.id === location.workspaceId)
      const topicId = owner?.id === SCRATCH_WORKSPACE_ID && scratchTopicIdFromDirectoryName(location.path.split('/', 1)[0]!)
      const topic = topicId ? await mockApi.scratch.readTopic(location.workspaceId, topicId) : null
      if (!owner || owner.hostId !== expected.hostId || scratchWorkspaceFilePath(owner, topic ? [topic] : [], location.path) !== expected.path)
        throw new Error('The selected folder moved. Refresh its Files view before opening the project.')
      return mockApi.workspaces.add(expected)
    },
    add: async (input) => {
      const existing = mockConfig.workspaces.find(item => item.hostId === input.hostId && item.path === input.path)
      if (existing) return structuredClone(existing)
      const item = {
        id: mintObjectId(),
        name: input.name?.trim() || input.path.split(/[\\/]/).filter(Boolean).pop() || input.path,
        hostId: input.hostId,
        path: input.path,
        kind: 'folder' as const
      }
      mockConfig.workspaces.push(item)
      for (const listener of configListeners) listener(structuredClone(mockConfig))
      return structuredClone(item)
    },
    listBranches: async (workspaceId) => {
      const workspace = mockConfig.workspaces.find((item) => item.id === workspaceId)
      if (!workspace) throw new Error(`Unknown workspace: ${workspaceId}`)
      const repoPath = workspace.repoPath ?? workspace.path
      const related = mockConfig.workspaces.filter(
        (item) => item.hostId === workspace.hostId && (item.repoPath ?? item.path) === repoPath
      )
      const records: WorkspaceBranchRecord[] = related.map((item) => ({
        name: item.branch ?? 'main',
        worktreePath: item.path,
        workspaceId: item.id,
        isCurrent: item.id === workspaceId
      }))
      if (workspace.hostId === 'local' && !records.some((item) => item.name === 'feature/new-tab')) {
        records.push({ name: 'feature/new-tab', worktreePath: null, workspaceId: null, isCurrent: false })
      }
      return { kind: 'git-repository', hostId: workspace.hostId, repoPath, branches: records }
    },
    openBranch: async (workspaceId, branch, expected) => {
      const snapshot = await mockApi.workspaces.listBranches(workspaceId)
      if (snapshot.kind !== 'git-repository') throw new Error('Workspace is not a Git repository')
      const record = snapshot.branches.find((item) => item.name === branch)
      if (!record?.worktreePath) throw new Error(`Branch has no worktree: ${branch}`)
      let workspace = mockConfig.workspaces.find(
        (item) => item.hostId === snapshot.hostId && item.path === record.worktreePath
      )
      const source = mockConfig.workspaces.find(item => item.id === workspaceId)
      if (!source || source.closeout || source.path !== expected.workspacePath || snapshot.hostId !== expected.hostId ||
          snapshot.repoPath !== expected.repoPath || record.worktreePath !== expected.worktreePath ||
          workspace?.closeout || (workspace?.id ?? null) !== expected.targetWorkspaceId) {
        throw new Error('The branch worktree changed. Refresh branches and choose the worktree again.')
      }
      if (!workspace) {
        workspace = {
          id: mintObjectId(),
          name: branch,
          hostId: snapshot.hostId,
          path: record.worktreePath,
          kind: 'worktree',
          repoPath: snapshot.repoPath,
          branch
        }
        mockConfig.workspaces.push(workspace)
      }
      return { config: structuredClone(mockConfig), workspace: structuredClone(workspace) }
    },
    createWorktreeForBranch: async (input) => {
      const source = mockConfig.workspaces.find((item) => item.id === input.workspaceId)
      if (!source) throw new Error(`Unknown workspace: ${input.workspaceId}`)
      const workspace = {
        id: mintObjectId(),
        name: input.branch,
        hostId: source.hostId,
        path: input.path,
        kind: 'worktree' as const,
        repoPath: source.repoPath ?? source.path,
        branch: input.branch
      }
      mockConfig.workspaces.push(workspace)
      return { config: structuredClone(mockConfig), workspace: structuredClone(workspace) }
    },
    // 预览环境没有 git，无法真的移除 worktree。`retained` 正是「还在盘上」的那个答案，所以说实话
    // 就够了，不需要第三种词汇：假装 removed 会让界面把一条还在的记录从列表里划掉。
    //
    // `git-failed` 而不是 `uncommitted-changes`：这里没有脏树，是根本没有 git。那一档会把用户带到
    // 「要不要丢弃未提交的产出？」对话框，而这里没有任何产出可丢——多点一次只会再失败一次。
    removeWorktree: async () => ({
      status: 'retained',
      retention: 'git-failed',
      reason: 'Removing a worktree needs the desktop app.'
    }),
    // 预览环境没有 git，数不出独有提交——所以给「没查出来」那一档的原话。不说「已在别处」：那是一句
    // 安心话，而这里根本没查。措辞取自 branchRetentionNote(null)，不在这里另写一句。
    worktreeRemovalNotice: async () => ({
      note: 'Whether this branch holds work that exists nowhere else could not be checked.'
    }),
    // The web preview has no git and no processes, so a fan-out cannot be simulated honestly. Refusing
    // is the truthful answer — a fake set of "launched" lanes would be worse than no answer.
    runFanOut: async () => ({ kind: 'rejected', reason: 'Fan-out needs the desktop app.' }),
    keepOneOfFanOut: async (input) => ({ keptWorkspaceId: input.keepWorkspaceId, outcomes: [] })
  },
  files: {
    sharePublic: async params => ({ operationId: params.operationId, status: 'unknown', promotions: params.promotions.map(item => ({ operationId: item.operationId, shared: null, source: null })), destination: null, code: 'FILE_SHARE_UNCONFIRMED', message: 'Sharing content requires the connected desktop Host. The original draft and operation are kept.' }),
    shareUndoPublic: async params => ({ operationId: params.destination.operationId!, status: 'unknown', destination: null, collections: [], code: 'FILE_SHARE_UNDO_UNCONFIRMED', message: 'Removing this saved use requires the original connected Host. Its operation and draft are kept.' }),
    inspectSharePublic: async params => params.mode === 'undo' ? { mode: 'undo', result: { operationId: params.request.destination.operationId!, status: 'unknown', destination: null, collections: [], code: 'FILE_SHARE_UNDO_UNCONFIRMED', message: 'The original saved-use removal requires its connected Host. The operation and draft are kept.' } } : params.mode === 'request' ? { mode: 'request', result: { operationId: params.request.operationId, status: 'unknown', promotions: params.request.promotions.map(item => ({ operationId: item.operationId, shared: null, source: null })), destination: null, code: 'FILE_SHARE_UNCONFIRMED', message: 'The original shared-content save is unconfirmed. Reconnect its original Host to check this same operation.' } } : { mode: 'shared', current: { resource: null, result: { status: 'unknown', code: 'FILE_RESOURCE_UNCONFIRMED', message: 'The original shared file could not be observed.' } }, declaration: { status: 'unconfirmed', message: 'The original shared Markdown file requires its connected Host.' }, create: { status: 'unknown', code: 'FILE_SHARE_UNCONFIRMED', message: 'The original creation receipt is unconfirmed.' }, source: { status: 'unknown', code: 'FILE_SHARE_UNCONFIRMED', message: 'The original source receipt is unconfirmed.' }, destination: { status: 'unknown', code: 'FILE_SHARE_UNCONFIRMED', message: 'The original destination receipt is unconfirmed.' }, batch: { status: 'unknown', message: 'The complete original operation is unconfirmed.' } },
    readPublic: async () => ({ resource: null, result: { status: 'unknown', code: 'FILE_RESOURCE_UNCONFIRMED', message: 'Original file discovery requires the connected desktop Host. The original reference is retained.' } }),
    listPublic: async () => ({ resource: null, result: { status: 'unknown', code: 'FILE_RESOURCE_UNCONFIRMED', message: 'Connect to the original Host to read its notes.' } }),
    writePublic: async () => ({ resource: null, result: { status: 'unknown', code: 'FILE_WRITE_UNCONFIRMED', message: 'Connect to the original Host to save this Note.' } }),
    createPublic: async () => ({ resource: null, result: { status: 'unknown', code: 'FILE_CREATE_UNCONFIRMED', message: 'File creation requires the connected desktop Host. The original draft and target are retained.' } }),
    importPublic: async params => ({ operationId: params.operationId, resource: null, result: { status: 'unknown', code: 'FILE_IMPORT_UNCONFIRMED', message: 'File import requires the original Desktop Host. Your selected file and draft are retained.' } }),
    historyPublic: async () => ({ resource: null, result: { status: 'unknown', code: 'FILE_HISTORY_UNCONFIRMED', message: 'Original Note history requires the connected desktop Host. The original file and history selection are retained.' } }),
    restorePublic: async params => ({ resource: null, result: { status: 'unknown', code: 'FILE_RESTORE_UNCONFIRMED', message: 'Original Note restoration requires the connected desktop Host. Keep this same operation and selection.', noteHistory: { status: 'unconfirmed', eventId: params.operationId, reason: 'The original Host is unavailable; this operation has not been replayed.' } } }),
    undoPublic: async params => ({ resource: null, result: { status: 'unknown', code: 'FILE_UNDO_UNCONFIRMED', message: 'Original Note undo requires the connected desktop Host. Keep this same operation and batch selection.', noteHistory: { status: 'unconfirmed', eventId: params.operationId, reason: 'The original Host is unavailable; this operation has not been replayed.' } } }),
    list: async () => { throw new Error('Project file discovery requires the connected desktop Host. Recent files remain available.') },
    readDirectory: async (_workspaceId, path) =>
      [...mockFiles.entries()]
        .filter(([entryPath]) => mockParent(entryPath) === path)
        .map(([entryPath, content]) => ({
          name: mockName(entryPath),
          path: entryPath,
          isDirectory: content === null,
          isSymlink: false
        }))
        .sort((a, b) =>
          a.isDirectory === b.isDirectory
            ? a.name.localeCompare(b.name)
            : a.isDirectory
              ? -1
              : 1
        ),
    read: async (_workspaceId, path) => {
      const content = mockFiles.get(path)
      if (content === null) return { status: 'directory' }
      if (typeof content !== 'string') return { status: 'deleted' }
      return {
        status: 'read',
        document: { path, content, revision: mockFileRevisions.get(path) ?? `mock:${++mockRevisionSequence}` }
      }
    },
    readBookmark: async (_workspaceId, path) => {
      const kind = bookmarkKindForPath(path)
      if (!kind) return null
      const content = mockFiles.get(path)
      if (typeof content !== 'string') return { url: null, binary: false }
      return { url: parseBookmarkUrl(kind, content), binary: isBinaryContent(content) }
    },
    readPreview: async () => ({ status: 'unavailable', code: 'WEB_PREVIEW_FILES_UNAVAILABLE', message: 'Workspace bytes preview is available in the desktop application.' }),
    readPreviewResource: async () => { throw new Error('Preview resources require the original Desktop file owner.') },
    cancelPreviewResource: async () => {},
    openHtmlPreview: async () => { throw new Error('HTML workspace preview is available in the desktop application.') },
    releaseHtmlPreview: async () => {},
    openMediaStream: async () => ({ status: 'unavailable', code: 'WEB_MEDIA_PLAYBACK_UNAVAILABLE', message: 'Workspace media playback is available in the desktop application.' }),
    releaseMediaStream: async () => {},
    mediaStreamStatus: async () => ({ state: 'released' }),
    openBook: async () => { throw new Error('The isolated book reader is available in the desktop application.') },
    loadBookSection: async () => { throw new Error('The isolated book reader is available in the desktop application.') },
    unloadBookSection: async () => {},
    resolveBookHref: async () => null,
    closeBook: async () => {},
    openSource: async () => ({ status: 'unavailable', code: 'WEB_FILE_SOURCE_UNAVAILABLE', message: 'Original file byte sources are available in the desktop application.' }),
    readSource: async () => ({ status: 'unavailable', code: 'WEB_FILE_SOURCE_UNAVAILABLE', message: 'Original file byte sources are available in the desktop application.' }),
    cancelSourceRead: async () => {},
    releaseSource: async () => {},
    comicArchiveEntries: async () => ({ status: 'unavailable', code: 'WEB_FILE_SOURCE_UNAVAILABLE', message: 'Comic archives are available in the desktop application.' }),
    readComicArchiveEntry: async () => ({ status: 'unavailable', code: 'WEB_FILE_SOURCE_UNAVAILABLE', message: 'Comic archives are available in the desktop application.' }),
    renderDiagram: async () => { throw new Error('Isolated diagram rendering is available in the desktop application.') },
    cancelDiagram: async () => {},
    build: async () => { throw new Error('File compilation is available in the desktop application.') },
    inspectBuild: async () => undefined,
    cancelBuild: async () => undefined,
    releaseBuild: async () => {},
    write: async (workspaceId, input) => {
      const observedRevision = mockFileRevisions.get(input.path) ?? null
      if (observedRevision !== input.expectedRevision) {
        return { status: 'conflict', observedRevision }
      }
      const revision = `mock:${++mockRevisionSequence}`
      mockFiles.set(input.path, input.content)
      mockFileRevisions.set(input.path, revision)
      queueMicrotask(() => invalidateMockFile(workspaceId, input.path))
      return { status: 'written', revision }
    },
    observe: async (workspaceId, path) => {
      mockObservedFiles.add(`${workspaceId}\0${path}`)
    },
    unobserve: async (workspaceId, path) => {
      mockObservedFiles.delete(`${workspaceId}\0${path}`)
    },
    onInvalidated(listener) {
      mockFileInvalidationListeners.add(listener)
      return () => mockFileInvalidationListeners.delete(listener)
    },
    openSystem: async location => {
      if (location.kind === 'source') throw new Error('The original Source Files owner is unavailable in this preview.')
      if (!mockFiles.has(location.path)) throw new Error(`Could not open ${location.path}`)
    },
    reveal: async location => {
      if (location.kind === 'source') throw new Error('The original Source Files owner is unavailable in this preview.')
    }
  },
  objectAvatars: { call: async () => { throw new Error('Object avatar publication requires its original Desktop owner and authenticated actor. The exact request and current choice are retained.') } },
  spaceObjects: {
    appearance: async () => { throw new Error('Local image recognition requires the desktop filesystem owner.') },
    previewAvatar: async () => { throw new Error('Avatar image processing is not available in the web preview.') },
    readAvatar: async () => { throw new Error('Avatar file storage is not available in the web preview.') }
  },
  scratch: {
    setMoteArchived: async () => { throw new Error('Mote archive writes require the original desktop filesystem owner. The current Mote is kept.') },
    previewMoteAvatar: async () => { throw new Error('Avatar image processing is not available in the web preview.') },
    saveMoteAvatar: async () => { throw new Error('Avatar file storage is not available in the web preview.') },
    readMoteAvatar: async () => { throw new Error('Avatar file storage is not available in the web preview.') },
    listTopics: async (workspaceId) => {
      const topicIds = [...mockFiles.entries()].flatMap(([path, content]) => {
        if (content !== null || path.includes('/')) return []
        const topicId = scratchTopicIdFromDirectoryName(path)
        return topicId ? [topicId] : []
      })
      topicIds.sort((left, right) => left < right ? -1 : left > right ? 1 : 0)
      return await Promise.all(topicIds.map(async (topicId) =>
        (await mockApi.scratch.readTopic(workspaceId, topicId))!
      ))
    },
    readTopic: async (_workspaceId, topicId) => {
      const directoryPath = scratchTopicDirectoryName(topicId)
      const topicPath = `${directoryPath}/topic.md`
      const content = mockFiles.get(topicPath)
      if (typeof content !== 'string') return null
      const lines = content.split(/\r?\n/)
      const title = lines.find((line) => /^#\s+\S/.test(line))?.replace(/^#\s+/, '').trim() || 'Untitled Topic'
      const summary = lines.find((line) => {
        const value = line.trim()
        return Boolean(value && !value.startsWith('#'))
      })?.trim() ?? ''
      return {
        id: topicId,
        directoryPath,
        topicPath,
        title,
        summary,
        ...(mockFiles.has(`${directoryPath}/${MOTE_SOUL_PATH}`) ? {
          soul: { path: `${directoryPath}/${MOTE_SOUL_PATH}`, content: mockFiles.get(`${directoryPath}/${MOTE_SOUL_PATH}`)!, version: 'mock-soul' }
        } : {}),
        collaborators: [...mockFiles.keys()].flatMap((path) => {
          const prefix = `${directoryPath}/.agents/`
          if (!path.startsWith(prefix)) return []
          const fileName = path.slice(prefix.length)
          const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.identity\.md$/.exec(fileName)
          return match ? [{ fileName, providerId: match[1]!, sessionId: match[2]! }] : []
        }),
        wiki: {
          path: `${directoryPath}/${SCRATCH_TOPIC_WIKI_PATH}`,
          content: mockFiles.get(`${directoryPath}/${SCRATCH_TOPIC_WIKI_PATH}`) ?? DEFAULT_TOPIC_WIKI,
          version: 'mock-topic-wiki',
          source: mockFiles.has(`${directoryPath}/${SCRATCH_TOPIC_WIKI_PATH}`) ? 'user' : 'default',
          enabled: mockWikiEnabled.get(topicId) ?? true,
          updatedAt: null
        }
      }
    },
    ensureMote: async (workspaceId, topicId) => {
      const snapshot = await mockApi.scratch.ensureTopic(workspaceId, topicId)
      const path = `${snapshot.directoryPath}/${MOTE_SOUL_PATH}`
      if (!mockFiles.has(path)) mockFiles.set(path, DEFAULT_MOTE_SOUL)
      return (await mockApi.scratch.readTopic(workspaceId, topicId))!
    },
    ensureTopic: async (workspaceId, topicId) => {
      const directoryPath = scratchTopicDirectoryName(topicId)
      mockFiles.set(directoryPath, null)
      mockFiles.set(`${directoryPath}/outcome`, null)
      mockFiles.set(`${directoryPath}/refs`, null)
      mockFiles.set(`${directoryPath}/.agents`, null)
      mockFiles.set(`${directoryPath}/.agentmux`, null)
      const topicPath = `${directoryPath}/topic.md`
      if (!mockFiles.has(topicPath)) {
        mockFiles.set(topicPath, '# Untitled Topic\n\nDescribe the shared goal.\n')
        mockFileRevisions.set(topicPath, `mock:${++mockRevisionSequence}`)
      }
      if (!mockFiles.has(`${directoryPath}/${SCRATCH_TOPIC_WIKI_PATH}`)) {
        mockFiles.set(`${directoryPath}/${SCRATCH_TOPIC_WIKI_PATH}`, DEFAULT_TOPIC_WIKI)
      }
      return (await mockApi.scratch.readTopic(workspaceId, topicId))!
    },
    renameTitle: async (workspaceId, topicId, title) => {
      const normalized = title.trim()
      if (!normalized) throw new Error('Scratch Topic title cannot be empty')
      if (/[\r\n]/.test(normalized)) throw new Error('Scratch Topic title must be one line')
      if (normalized.length > SCRATCH_TOPIC_TITLE_MAX_LENGTH) {
        throw new Error(`Scratch Topic title cannot exceed ${SCRATCH_TOPIC_TITLE_MAX_LENGTH} characters`)
      }
      const topic = await mockApi.scratch.readTopic(workspaceId, topicId)
      if (!topic) throw new Error('Scratch Topic no longer exists')
      const content = mockFiles.get(topic.topicPath)
      if (typeof content !== 'string') throw new Error('Scratch Topic no longer exists')
      const heading = /^#[^\S\r\n]+[^\r\n]*(?=\r?$)/m
      const newline = content.includes('\r\n') ? '\r\n' : '\n'
      mockFiles.set(
        topic.topicPath,
        heading.test(content)
          ? content.replace(heading, `# ${normalized}`)
          : `# ${normalized}${newline}${newline}${content}`
      )
      mockFileRevisions.set(topic.topicPath, `mock:${++mockRevisionSequence}`)
      queueMicrotask(() => invalidateMockFile(workspaceId, topic.topicPath))
      return (await mockApi.scratch.readTopic(workspaceId, topicId))!
    },
    setWikiEnabled: async (workspaceId, topicId, enabled) => {
      const topic = await mockApi.scratch.readTopic(workspaceId, topicId)
      if (!topic) throw new Error('Scratch Topic no longer exists')
      mockWikiEnabled.set(topicId, enabled)
      return { ...topic, wiki: { ...topic.wiki!, enabled } }
    },
    resetWiki: async (workspaceId, topicId) => {
      const topic = await mockApi.scratch.readTopic(workspaceId, topicId)
      if (!topic) throw new Error('Scratch Topic no longer exists')
      mockFiles.set(topic.wiki?.path ?? `${topic.directoryPath}/${SCRATCH_TOPIC_WIKI_PATH}`, DEFAULT_TOPIC_WIKI)
      mockWikiEnabled.set(topicId, true)
      return (await mockApi.scratch.readTopic(workspaceId, topicId))!
    }
  },
  ui: {
    onEnvironmentWarning: () => () => {},
    onAppIconIssue: () => () => {},
    readRuntimeVersion: async () => null,
    readLoadedIdentity: async () => ({ package: null, renderer: null }),
    initialTheme: null,
    workbenchWindows: {
      ready: async () => null,
      call: async () => { throw new Error('Native workbench windows are available in Desktop.') },
      onRequest: () => () => {}, respond: () => {}, onChanged: () => () => {}
    },
    onNativeBrowserInput: () => () => {},
    nativeOverlayFocus: () => false,
    nativeBrowserVisibility: async () => ({ revision: 0, bounds: [] }),
    onNativeBrowserVisibility: () => () => {},
    publishNativeOverlays: async () => ({ projected: 0, capturedPixels: 0 }),
    onNativeOverlayWarning: () => () => {},
    readObjectAvatarRequests: async () => [],
    keepObjectAvatarRequest: async () => { throw new Error('Original avatar request preservation requires the Desktop user-state owner. The save was not sent.') },
    retireObjectAvatarRequest: async () => { throw new Error('Original avatar request retirement requires the Desktop user-state owner.') },
    readTerminalRegionReading: async () => null,
    writeTerminalRegionReading: async () => {},
    readFileViewReading: async () => null,
    writeFileViewReading: async () => null,
    surveyDeriveHistory: async () => { throw new Error('Saved Derive history is only available in Desktop.') },
    readSourceSetupDraft: async () => previewSourceSetupDraft,
    writeSourceSetupDraft: async (expected, value) => {
      if ((previewSourceSetupDraft?.revision ?? null) !== expected) throw new Error('The saved source draft changed.')
      previewSourceSetupDraft = value
      return value?.revision ?? null
    },
    readKnowledgeDraft: async key => previewKnowledgeDrafts.get(key) ?? null,
    writeKnowledgeDraft: async (key, expected, value) => {
      if ((previewKnowledgeDrafts.get(key)?.revision ?? null) !== expected) throw new Error('The saved knowledge draft changed.')
      if (value) previewKnowledgeDrafts.set(key, value)
      else previewKnowledgeDrafts.delete(key)
      return value?.revision ?? null
    },
    readSideQuestionDraft: async owner => previewSideQuestionDrafts.get(sideQuestionDraftKey(owner)) ?? null,
    readAttentionQuestionDraft: async owner => {
      const { original, version } = attentionQuestionDraftAddress(owner)
      const versions = previewAttentionQuestionDrafts.get(original)
      const answers = versions?.get(version)
      return { answers: answers ?? [], changedVersion: Boolean(versions?.size && !answers) }
    },
    editAttentionQuestionDraft: async (owner, delta) => {
      const { original, version } = attentionQuestionDraftAddress(owner)
      const versions = previewAttentionQuestionDrafts.get(original) ?? new Map()
      previewAttentionQuestionDrafts.set(original, versions)
      const answers = new Map<string, import('@agentmux/core').AgentMuxQuestionAnswer>(
        versions.get(version)?.map((answer: import('@agentmux/core').AgentMuxQuestionAnswer) => [answer.questionId, answer]))
      for (const answer of delta) answers.set(answer.questionId, answer)
      const saved = [...answers.values()]
      versions.set(version, saved)
      return saved
    },
    writeSideQuestionDraft: async (owner, expected, value) => {
      const key = sideQuestionDraftKey(owner)
      if ((previewSideQuestionDrafts.get(key)?.revision ?? null) !== expected) throw new Error('The saved side question changed.')
      if (value) previewSideQuestionDrafts.set(key, value)
      else previewSideQuestionDrafts.delete(key)
      return value?.revision ?? null
    },
    readWorkbenchState: async () => null,
    readWorkbenchInputArchive: async () => ({ entries: [], nextCursor: null }),
    readStorageRecovery: async () => { throw new Error('Storage recovery status requires the original Desktop Host.') },
    readCliCatalog: async () => { throw new Error('The local command reference requires AgentMux Desktop.') },
    readCliHelp: async () => { throw new Error('The local command reference requires AgentMux Desktop.') },
    readMeshLocalDiagnostics: async () => { throw new Error('Local Mesh and Node diagnostics require AgentMux Desktop.') },
    readLocalRuntimeRecovery: async () => ({ state: 'unchanged' }),
    retryLocalRuntimeRecovery: async () => ({ state: 'unchanged' }),
    readNativeRuntimeRepair: async () => null,
    requestNativeRuntimeRepair: async () => null,
    retireUnstartedNativeRuntimeRepair: async () => null,
    prepareMeshIdentity: async () => { throw new Error('Separate Mesh identity setup requires AgentMux Desktop.') },
    openMeshDevice: async () => { throw new Error('Opening a device workspace requires AgentMux Desktop.') },
    onMeshDeviceConnected: () => () => {},
    resolveMeshDeviceLink: async () => { throw new Error('Reading a pinned device link requires AgentMux Desktop.') },
    createStorageBackup: async () => { throw new Error('Backup creation requires the original Desktop Host.') },
    importWorkbenchState: async value => value,
    writeWorkbenchState: async () => null,
    requestStorageFlush: async () => {},
    rendererUpdateReady: async () => {},
    recordStartupFailure: async () => false,
    inspectDefaultBrowser: async () => ({ platform: 'web', outcome: 'unsupported', protocols: null }),
    openDefaultBrowserSettings: async () => { throw new Error('Default browser settings require the desktop app.') },
    hasPendingSurveyPage: async () => false,
    spatialLinksReady: async () => {},
    openObjectLink: async () => { throw new Error('Object link navigation requires the desktop app. Open its original work surface in Desktop and retry.') },
    onSpatialLinkIssue: () => () => {},
    captureScreenshot: async () => { throw new Error('Screen selection requires the desktop app.') },
    exportScreenshot: async () => { throw new Error('PNG export requires the desktop app. Copy PNG remains available.') },
    pinScreenshot: async () => { throw new Error('Pinned images require the desktop app. Copy PNG remains available.') },
    inspectScreenshotPin: async () => { throw new Error('Pinned image inspection requires the desktop app. Your image and other outputs remain available.') },
    screenshotShortcutStatus: async () => ({ state: 'unavailable', accelerator: screenshotShortcutAccelerator(SCREENSHOT_SHORTCUT.chord), message: 'System shortcuts require the desktop app.',
      alternate: { state: 'unavailable', accelerator: screenshotShortcutAccelerator(SCREENSHOT_SHORTCUT_ALTERNATE.chord), message: 'System shortcuts require the desktop app.' } }),
    onScreenshotIssue: () => () => {},
    listAgentSkills: async () => { throw new Error('Skill discovery requires the desktop app.') },
    listWorkspaceSkills: async () => { throw new Error('Skill discovery requires the desktop app.') },
    readClipboardText: async () => '',
    writeClipboardText: async () => {},
    writeClipboardImage: async () => {},
    openExternal: async () => {},
    // No native dialog outside Electron; dismissing is the honest answer.
    chooseFiles: async () => null,
    chooseDirectory: async () => { throw new Error('Native folder selection is unavailable in this client. Enter the directory manually.') },
    exportTheme: async document => {
      const text = serializeThemeFile(document)
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
      const link = window.document.createElement('a')
      link.href = url; link.download = `${document.id}.agentmux-theme.json`
      window.document.body.append(link)
      try { link.click() } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 0) }
      return { status: 'download-requested' }
    },
    pathForFile: () => '',
    retainInputImage: async () => { throw new Error('Sharing a selected local image requires the desktop app.') },
    savePastedImage: async () => { throw new Error('Pasting images requires the desktop app.') },
    // No main process to confine a read to the pasted directory, so null is the honest answer: the
    // conversation renderer treats it exactly as "not a readable pasted image" and keeps the plain-text
    // reference, the same pre-feature behaviour. Not a throw — null IS the documented fallback signal.
    captureTimelineKeyframe: async () => null,
    readPastedImage: async () => null,
    // Browser preview has no Desktop crash log or native file-manager owner.
    revealCrashLog: async () => ({ path: '', outcome: 'check-failed', cause: { code: 'CONTROL_UNAVAILABLE', message: 'Crash log diagnostics require the Desktop host.' } }),
    // A browser tab has no OS notification channel we own, so this reports unsupported rather than
    // claiming delivery. The caller's contract already handles that by falling back to the in-window
    // signal, which is all a web view can honestly offer.
    notifyAgentAttention: async () => ({
      status: 'unsupported' as const,
      reason: 'Native notifications require the desktop app.'
    }),
    // A web preview has no native Dock. False is platform absence, not a fake successful badge.
    setAgentAttentionCount: async () => false,
    // Nothing can raise one here, so nothing can be clicked; the unsubscribe is still real.
    onAgentAttentionActivate: () => () => {},
    getZoomFactor: () => 1,
    // A web preview has no View menu, so no zoom command arrives; the hosting browser zooms the preview itself.
    onZoomCommand: () => () => {},
    zoomInterface: async () => { throw new Error('Interface zoom requires the Desktop host; the hosting browser zooms this preview.') },
    onWindowResize(listener) {
      windowResizeListeners.add(listener)
      return () => windowResizeListeners.delete(listener)
    }
  },
  providers: {
    list: mockProviderCatalog,
    templateCatalog: () => mockProviderCatalog(),
    forHost: async hostId => {
      if (!mockConfig.hosts.some(host => host.id === hostId)) throw new Error('The selected Preview Host is unavailable.')
      return { routeHostId: hostId, runtimeId: null, observedAt: Date.now(), catalog: await mockProviderCatalog() }
    },
    probe: async () => { throw new Error('Check ACP on the executing Host in Desktop.') },
    listHookScopes: async () => { throw new Error('Hook scopes are available on the executing Host.') },
    inspectHookScope: async () => { throw new Error('Hook checks are available on the executing Host.') },
    updateHookScope: async () => { throw new Error('Hook updates are available on the executing Host.') },
    inspectHookActivation: async () => { throw new Error('Native Hook inspection is available on the executing Host.') }
  },
  executors: {
    unregister: async () => { throw new Error('Registration removal requires its original executing Host. The registration and existing work are retained.') },
    discover: async (hostId) => ({ routeHostId: hostId, runtimeId: `preview:${hostId}`, executors: Object.entries(mockConfig.executors).map(([executorId, config]) => ({
      executorId, label: config.label, providerId: config.providerId, command: config.providerId,
      source: 'provider-default' as const, configRevision: `preview:${hostId}:${executorId}`, availability: 'unknown' as const
    })) }),
    register: async () => { throw new Error('Saving a Host Executor requires the Desktop host.') },
    detect: async (executorId, hostId) => {
      const executor = Object.hasOwn(mockConfig.executors, executorId) ? mockConfig.executors[executorId] : undefined
      const host = mockConfig.hosts.find((item) => item.id === hostId)
      if (!executor || !host) throw new Error('The requested Executor or Host does not exist.')
      return { input: structuredClone({ executorId, providerId: executor.providerId, command: executor.command, host }),
        executable: executor.command,
        availability: hostId === 'studio' && ['hermes', 'pi'].includes(executorId) ? 'missing' : 'available' }
    }
  },
  control: {
    onRequest(listener) {
      mockControlListeners.add(listener)
      return () => mockControlListeners.delete(listener)
    }
  },
  workbenchClose: createPreviewWorkbenchClose(),
  storageRetention: {
    inspect: async () => { throw new Error('Backup retention requires the local Desktop Host.') },
    preview: async () => { throw new Error('Backup retention requires the local Desktop Host.') },
    apply: async () => { throw new Error('Backup retention requires the local Desktop Host.') }
  },
  workbenchRecovery: {
    inspect: async () => ({
      document: { availability: 'unconfirmed', state: 'unconfirmed', canRestore: false, issue: 'DESKTOP_WORKBENCH_HOST_UNAVAILABLE', checkedAt: Date.now() },
      inventory: { state: 'unavailable', issue: 'DESKTOP_WORKBENCH_HOST_UNAVAILABLE' }
    }),
    prepare: async () => { throw new Error('Worksurface recovery requires the local Desktop Host.') },
    apply: async () => { throw new Error('Worksurface recovery requires the local Desktop Host.') },
    check: async () => { throw new Error('Worksurface recovery requires the local Desktop Host.') },
    rebuild: async () => { throw new Error('Workbench creation requires the local Desktop Host.') },
    signingInspect: async () => { throw new Error('Agent signing recovery requires the local Desktop Host.') },
    signingReplace: async () => { throw new Error('Agent signing recovery requires the local Desktop Host.') }
  },
  continuousProgress: {
    goals: async () => { throw new Error('Goal continuation facts require the original background Host.') },
    goalAction: async () => { throw new Error('Goal continuation actions require the original background Host.') },
    list: async () => ({ loops: [] }),
    create: async () => { throw new Error('Continuous progress requires the background Host.') },
    update: async () => { throw new Error('Saving continuous progress requires the background Host. Your draft is kept.') },
    action: async () => { throw new Error('Continuous progress requires the background Host.') },
    pauseForInput: async () => {},
  },
  schedule: {
    timeline: async () => { throw new Error('The personal timeline requires its connected Host.') },
    readResult: async () => { throw new Error('The original schedule result requires its connected Host.') },
    catalog: async () => { throw new Error('Schedule catalog requires the connected background Host.') },
    subscribe: async () => { throw new Error('Saving a subscription requires the connected background Host. Your request is retained.') },
    list: async () => { throw new Error('Arrangement discovery requires the connected background Host. Existing work is retained.') },
    history: async () => { throw new Error('Recorded arrangement history requires its connected background Host.') },
    inspect: async () => { throw new Error('Arrangement inspection requires the connected background Host. The original reference is retained.') },
    create: async () => { throw new Error('Saving an arrangement requires the connected background Host. The message is retained.') },
    editOccurrence: async () => { throw new Error('Saving an occurrence change requires the connected background Host. The request is retained.') },
    pause: async () => { throw new Error('Pausing an arrangement requires the connected background Host. Its state is unconfirmed.') },
    resume: async () => { throw new Error('Resuming an arrangement requires the connected background Host. Its state is unconfirmed.') },
    cancel: async () => { throw new Error('Cancelling an arrangement requires the connected background Host. Its state is unconfirmed.') }
  },
  sessions: {
    // This mock owns only the preview's ephemeral creation namespace. Live
    // Desktop uses the typed preload/Main/Core reader below.
    readInputEpoch: async () => null,
    owner: async () => { throw new Error('The original Agent Runtime identity requires its connected desktop Host. Its existing work remains available.') },
    takeovers: async () => { throw new Error('Recorded Takeover destinations require the original desktop Core. The Agent and its source remain available.') },
    takeoverDeliver: async () => { throw new Error('Delivering an existing-Agent Takeover requires its original desktop Core. The request and original work remain available.') },
    takeoverDeliverInspect: async () => { throw new Error('Checking an existing-Agent Takeover requires its original desktop Core. The request and original work remain available.') },
    takeoverAdvance: async () => { throw new Error('The original Takeover owner is unavailable in this web preview.') },
    takeoverCancel: async () => { throw new Error('Cancelling this Takeover requires its original desktop Core. The request and original work remain available.') },
    takeoverCancelInspect: async () => { throw new Error('Checking this Takeover cancellation requires its original desktop Core. Its original request is retained.') },
    dispatches: async () => { throw new Error('Original supervised collaboration records require the connected desktop Host. The Session and existing records remain available.') },
    dispatch: async () => { throw new Error('Original collaboration message details require the connected desktop Host. The selected source is retained.') },
    listMessages: async () => { throw new Error('Original A2A messages require their connected Host. The current reading window is retained.') },
    readMessage: async () => { throw new Error('The original A2A body requires its connected Host. Keep the original message ID and selection.') },
    notifyMessage: async () => { throw new Error('Notification requires the original connected Host. The message and notification operation are retained; refresh its receipt before another action.') },
    approveOutboxMessage: async () => { throw new Error('Message approval requires the original connected Host. The signed message is retained.') },
    inspectMessageNotification: async () => { throw new Error('The original notification receipt is unavailable. Keep its operation ID and refresh this same receipt.') },
    messageEvents: async () => { throw new Error('Original A2A event reading requires its connected Host. The participant and reading window remain available.') },
    spawns: async () => { throw new Error('Original Agent creation relationships require their connected Host. The original Session identity is retained.') },
    notifyInputOccupation: async () => { throw new Error('User input observation requires the connected desktop Host. The original Agent and draft remain available.') },
    nativeSessions: async input => ({ hostId: input.hostId, executorId: input.executorId,
      providerId: mockConfig.executors[input.executorId]?.providerId ?? 'codex',
      availability: 'unsupported', capabilities: mockStructuredCapabilities, sessions: [], issues: [] }),
    nativeHistoryPage: async () => { throw new Error('Saved Provider conversation details require the connected desktop Host. The source and Resume remain available.') },
    nativeHistoryResource: async () => { throw new Error('Recorded conversation content requires the connected desktop Host. The original source is retained.') },
    observeStorage: async (control) => ({
      run: control.run,
      runtime: { hostId: control.hostId, instanceId: 'preview-runtime', processId: null, buildIdentity: 'web-preview', protocolVersion: 22 },
      observedAt: Date.now(),
      status: 'unsupported',
      message: 'The web preview has no Runtime storage owner. Storage capacity and persistence state are unknown.'
    }),
    creation: async () => { throw new Error('A Core creation receipt requires the Desktop host.') },
    continueCreation: async () => { throw new Error('Continuing the original creation requires the Desktop host.') },
    resolveCreationSessionId: async (_hostId, createOperationId) => deriveAgentSessionId(createOperationId),
    snapshot: async hostId => structuredClone(hostId === undefined ? mockSnapshot : {
      ...mockSnapshot, observedHostIds: mockConfig.hosts.some(host => host.id === hostId) ? [hostId] : [],
      sessions: mockSnapshot.sessions.filter(session => session.hostId === hostId),
      recoveryCandidates: mockSnapshot.recoveryCandidates.filter(candidate => candidate.hostId === hostId),
      runtimeEndpointWarnings: mockSnapshot.runtimeEndpointWarnings?.filter(warning => warning.hostId === hostId) ?? [],
      runtimeOwnershipWarnings: mockSnapshot.runtimeOwnershipWarnings?.filter(id => id === hostId) ?? []
    }),
    nameMetadata: async () => ({ sessionNameMetadata: [] }),
    syncRuntimeBindings: async () => [],
    endpointWarnings: async () => structuredClone(mockSnapshot.runtimeEndpointWarnings ?? []),
    resolveExecutionBinding: async () => null,
    executionCoordinatorTarget: async () => { throw new Error('Reading the original Coordinator requires its native Desktop owner.') },
    executionBinding: async () => null,
    rejoinExecutionBinding: async () => { throw new Error('Original tool connection recovery requires the native Desktop.') },
    continueExecution: async () => { throw new Error('Continuing the original split creation requires the native Desktop.') },
    observeExecutionBinding: (_bindingId, listener) => { queueMicrotask(() => listener(null)); return () => {} },
    launchAgent: async (input) => {
      const executor = mockConfig.executors[input.executorId]
      if (!executor) throw new Error(`Unknown Agent Executor: ${input.executorId}`)
      const agentSessionId = input.agentSessionId ?? mintObjectId()
      const runId = mintObjectId()
      const session: SessionSnapshot = {
        id: agentSessionId,
        kind: 'agent',
        providerId: executor.providerId,
        executorId: input.executorId,
        capabilities: mockStructuredCapabilities,
        agentSessionUpdatedAt: Date.now(),
    promptSubmissionPredecessor: null,
        hostId: input.hostId || 'local',
        workspacePath: input.workspacePath,
        label: `${executor.label} · new session`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        processState: 'running',
        status: { state: 'running', source: 'run-process', observedAt: Date.now() },
        latestOutputBytes: 0,
        control: {
          kind: 'agent',
          hostId: input.hostId,
          agentSessionId,
          run: { runId }
        }
      }
      mockSnapshot.sessions.push(session)
      const timeline = initializePreviewTimeline({ agentSessionId: session.id, revision: 0, items: [] })
      mockTimelines[session.id] = timeline
      mockOutput.set(session.id, 'Starting agent…\r\n')
      return { session, timeline, projectionFailures: [], created: {
        kind: 'agent', agentSessionId: session.id, providerId: session.providerId,
        executorId: session.executorId, hostId: session.hostId, workspacePath: session.workspacePath,
        run: session.control.run, retiredRuns: [], createdAt: session.createdAt, updatedAt: session.updatedAt
      } }
    },
    launchTerminal: async (input) => {
      const runId = mintObjectId()
      const session: SessionSnapshot = {
        id: runId,
        kind: 'terminal',
        providerId: null,
        hostId: input.hostId || 'local',
        workspacePath: input.workspacePath,
        label: 'Terminal',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        processState: 'running',
        status: { state: 'running', source: 'run-process', observedAt: Date.now() },
        latestOutputBytes: 0,
        control: {
          kind: 'terminal',
          hostId: input.hostId,
          runId,
          run: { runId }
        }
      }
      mockSnapshot.sessions.push(session)
      mockOutput.set(session.id, '$ ')
      return session
    },
    timeline: async (control) => {
      const timeline = mockTimelines[control.agentSessionId]
      if (!timeline) throw new Error(`Timeline not found: ${control.agentSessionId}`)
      return structuredClone(timeline)
    },
    timelineBodyDemand: async () => null,
    timelineObservations: async sources => sources.map(source => {
      const timeline = source.hostId === 'local' ? mockTimelines[source.agentSessionId] : undefined
      return timeline ? { source, timeline: structuredClone(timeline) }
        : { source, issue: { code: 'TIMELINE_OBSERVATION_FAILED', message: 'Original preview Timeline is unavailable.' } }
    }),
    historySource: async reference => ({ reference, source: 'hostId' in reference
      ? (await mockHistorySources()).find(source => source.hostId === reference.hostId && source.agentSessionId === reference.agentSessionId) ?? null : null,
      issue: 'runtimeId' in reference ? { code: 'RUNTIME_UNAVAILABLE', message: 'The original Runtime binding requires Desktop.', recovery: 'Open Desktop to read the original owner.' } : null }),
    historySources: mockHistorySources,
    readUsage: async reference => ({ hostId: reference.hostId, agentSessionId: reference.agentSessionId,
      observedAt: Date.now(), lifecycle: { state: 'retired' as const },
      captured: { status: 'not-measured' as const, reason: 'Preview does not measure the original Core store.' },
      unmeasured: ['other-core-records', 'provider-native', 'ctxmux-runtime', 'shared-database-physical'] as const }),
    inspectRecord: async () => { throw new Error('Record inspection requires the original Desktop Core owner. Preview cannot confirm it.') },
    deleteRecord: async () => { throw new Error('Deleting an AgentMux record requires the original Desktop Core owner. No record was deleted.') },
    readHistory: async () => {
      throw new Error('Host input history queries are unavailable in the web preview. The current draft and existing records are kept.')
    },
    historyPage: async () => {
      throw new Error('Native conversation history is unavailable in the web preview.')
    },
    historyResource: async () => {
      throw new Error('Native conversation resources are unavailable in the web preview.')
    },
    confirmNativeSession: async () => {
      throw new Error('Native source confirmation requires the Core Session owner.')
    },
    observeHistory: async () => {
      throw Object.assign(new Error('Automatic native observation is unavailable in the web preview; Refresh remains available.'),
        { code: 'AGENT_SESSION_HISTORY_OBSERVATION_UNSUPPORTED' })
    },
    attach: async (control, afterByte = 0) => {
      const sessionId = control.kind === 'agent' ? control.agentSessionId : control.runId
      const session = mockSnapshot.sessions.find((item) => item.id === sessionId)
      if (!session) throw new Error(`Session not found: ${sessionId}`)
      const attachmentId = mintObjectId()
      mockAttachmentControls.set(attachmentId, control)
      return {
        attachmentId,
        session: structuredClone(session),
        currentSize: null,
        terminal: { type: 'unknown', reason: 'origin_unknown' },
        resizeRevision: 0,
        ...mockRetainedReplay(control, afterByte)
      }
    },
    refreshAttachment: async (control, attachmentId, afterByte) => {
      if (!attachmentId) return await mockApi.sessions.attach(control, afterByte)
      const owned = mockAttachmentControls.get(attachmentId)
      if (!owned || JSON.stringify(owned) !== JSON.stringify(control)) throw new Error('Attachment refresh requires its exact Session lease')
      const result = await mockApi.sessions.attach(control, afterByte)
      mockAttachmentControls.delete(result.attachmentId)
      return { ...result, attachmentId }
    },
    replay: async (attachmentId, afterByte, throughByte) => {
      const control = mockAttachmentControls.get(attachmentId)
      if (!control) throw new Error('Session Attachment not found')
      return mockRetainedReplay(control, afterByte, throughByte)
    },
    detach: async (attachmentId) => { mockAttachmentControls.delete(attachmentId) },
    paste: async (control, _text, terminalData) => {
      await mockApi.sessions.write(control, terminalData, 'user')
    },
    write: async (control, input) => {
      const sessionId = control.kind === 'agent' ? control.agentSessionId : control.runId
      const session = mockSnapshot.sessions.find((item) => item.id === sessionId)
      if (!session) return
      // 这个 mock 只做文本回显与 timeline 记账。真实通路上 onBinary 会送 latin1 字节，
      // 但 web 预览里没有旧式鼠标 TUI，这里按字符还原成文本即可，不引第二套字节账。
      const data = typeof input === 'string' ? input : String.fromCharCode(...input)
      const previous = mockOutput.get(sessionId) ?? ''
      mockOutput.set(sessionId, `${previous}${data}`)
      if (session.kind === 'agent' && data.trim()) {
        const observedAt = Date.now()
        const timeline = mockTimelines[session.id]
        if (!timeline) throw new Error(`Timeline not found: ${session.id}`)
        const item = {
          id: mintObjectId(),
          agentSessionId: session.id,
          kind: 'user_message' as const,
          status: 'complete' as const,
          source: 'user' as const,
          createdAt: observedAt,
          updatedAt: observedAt,
          title: 'Prompt',
          content: data.trim()
        }
        const previousStream = timeline.stream!
        timeline.revision += 1
        const position = { id: item.id, firstSequence: previousStream.sequence + 1,
          sequence: previousStream.sequence + 1, revision: conversationRevision(item) }
        const stream = { epoch: previousStream.epoch, sequence: position.sequence, revision: timeline.revision,
          origin: previousStream.origin, gaps: previousStream.gaps }
        timeline.items.push(item)
        timeline.stream = { ...stream, positions: [...previousStream.positions, position] }
        sessionListeners.forEach((listener) => listener({
          type: 'core',
          hostId: session.hostId,
          event: {
            type: 'agent-timeline',
            agentSessionId: session.id,
            revision: timeline.revision,
            sourceHostId: timeline.sourceHostId!, stream, position,
            mutation: {
              type: 'append',
              agentSessionId: session.id,
              item
            },
            evidence: {
              source: 'user',
              observedAt,
              run: { ...session.control.run }
            }
          }
        }))
      }
    },
    recordDeliveryFailure: async record => ({ logId: record.logId, availability: 'unavailable', record: null, persistence: null, issue: 'Preview has no diagnostic Host.' }),
    submitPrompt: async (control, prompt) => {
      if (control.kind === 'space-member-target') throw new Error('Original Space member input requires the original Desktop Core.')
      await mockApi.sessions.write(control.kind === 'configured-control' ? control.control : control, `${prompt.trim()}\r`, 'user')
    },
    replyQuestion: async () => { throw new Error('Native question replies require the original Desktop Core.') },
    inputMailbox: async () => { throw new Error('Original input mailbox reading requires the Desktop Runtime.') },
    inspectMoteInput: async () => { throw new Error('Original Mote input observation requires the Desktop Runtime.') },
    inspectInput: async () => { throw new Error('Original durable input inspection requires the Desktop Runtime.') },
    inspectSubmission: async () => { throw new Error('Original prompt submission inspection requires the Desktop Runtime.') },
    stopInputWaiting: async () => { throw new Error('Original durable waiting control requires the Desktop Runtime.') },
    rejoinInputWaiting: async () => { throw new Error('Original durable waiting control requires the Desktop Runtime.') },
    inspectInteraction: async () => null,
    respondInteraction: async (control, response, intent) => {
      const session = mockSnapshot.sessions.find((item) => item.id === control.agentSessionId)
      if (!session || session.kind !== 'agent') throw new Error(`Session not found: ${control.agentSessionId}`)
      if (!session.pendingInteraction || session.pendingInteraction.id !== response.requestId) {
        throw new Error('Agent interaction is not pending')
      }
      delete session.pendingInteraction
      session.updatedAt = Date.now()
      return { ...intent, agentSessionId: control.agentSessionId, run: control.run, response, delivery: 'bytes-accepted', nativeAdoption: 'unknown' }
    },
    inspectInformation: async () => { throw new Error('Native session information requires the original Host. Existing preview input remains available.') },
    inspectConfiguration: async () => { throw new Error('Session configuration requires the original native Host.') },
    setConfiguration: async () => { throw new Error('Session configuration requires the original native Host.') },
    setPosture: async () => { throw new Error('Provider posture intent needs the original Host; this preview has no Native input receipt.') },
    reconcileReopen: async () => { throw new Error('Confirming native continuation requires the original Host. This browser preview does not change Sessions.') },
    reopen: async () => { throw new Error('Continuing retired history requires the original native Host. This browser preview does not start a Run.') },
    resume: async (control, prompt) => {
      const session = mockSnapshot.sessions.find((item) => item.id === control.agentSessionId)
      if (!session || session.kind !== 'agent') throw new Error(`Session not found: ${control.agentSessionId}`)
      const runId = mintObjectId()
      session.processState = 'running'
      session.status = { state: 'running', source: 'run-process', observedAt: Date.now() }
      session.updatedAt = Date.now()
      session.control = { ...session.control, run: { runId } }
      await mockApi.sessions.write(session.control, `${prompt.trim()}\r`, 'user')
      return structuredClone(session)
    },
    restart: async () => { throw new Error('Restart requires the connected original Host. No Session or Run was changed.') },
    inspectStop: async () => { throw new Error('Stop inspection requires the original Host. No Stop request was sent.') },
    interrupt: async () => {},
    resize: async (_attachmentId, cols, rows) => ({ cols, rows }),
    controlContinuity: async () => { throw new Error('Recovery controls require the original native Host. This preview does not change a recovery intent.') },
    refresh: async (control) => {
      const sessionId = control.kind === 'agent' ? control.agentSessionId : control.runId
      const session = mockSnapshot.sessions.find((item) => item.id === sessionId)
      if (!session) throw new Error(`Session not found: ${sessionId}`)
      if (session.processState === 'interrupted') {
        session.processState = 'running'
        session.status = {
          state: 'running',
          source: 'run-process',
          observedAt: Date.now()
        }
      }
      return structuredClone(session)
    },
    recover: async (control, workspacePath, operationId, request) => {
      const sessionId = control.kind === 'agent' ? control.agentSessionId : control.runId
      const previous = mockSnapshot.sessions.find((item) => item.id === sessionId)
      if (control.kind === 'agent') {
        // Agents resume under the same agentSessionId with a fresh runId.
        if (!previous) throw new Error(`Session not found: ${sessionId}`)
        const runId = mintObjectId()
        previous.processState = 'running'
        previous.status = { state: 'running', source: 'run-process', observedAt: Date.now() }
        previous.updatedAt = Date.now()
        previous.control = { ...previous.control, run: { runId } } as typeof previous.control
        mockOutput.set(previous.id, 'Resuming agent…\r\n')
        return { kind: 'resumed' as const, session: structuredClone(previous) }
      }
      if (previous?.processState === 'running') return { kind: 'terminal-reattached' as const, session: structuredClone(previous) }
      if (request?.terminal?.action === 'inspect') return { kind: 'terminal-pending' as const, recovery: {
        kind: 'pending' as const, expectedRun: control.run, runtimeId: 'preview', operationId: operationId ?? mintObjectId(),
        phase: 'not_applied' as const, message: 'No recovery was started in this preview.'
      } }
      // Terminals relaunch as a brand-new Run in the same cwd.
      const runId = mintObjectId()
      const session: SessionSnapshot = {
        id: runId,
        kind: 'terminal',
        providerId: null,
        hostId: control.hostId || 'local',
        workspacePath: workspacePath ?? previous?.workspacePath ?? '~',
        label: 'Terminal',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        processState: 'running',
        status: { state: 'running', source: 'run-process', observedAt: Date.now() },
        latestOutputBytes: 0,
        control: { kind: 'terminal', hostId: control.hostId, runId, run: { runId } }
      }
      if (previous) mockSnapshot.sessions = mockSnapshot.sessions.filter((item) => item.id !== sessionId)
      mockSnapshot.sessions.push(session)
      mockOutput.set(session.id, '$ ')
      return { kind: 'terminal-restarted' as const, session }
    },
    // The preview has no Core lifecycle owner, so it has no Stop receipt to return.
    stop: async (control): Promise<undefined> => {
      const sessionId = control.kind === 'agent' ? control.agentSessionId : control.runId
      mockSnapshot.sessions = mockSnapshot.sessions.filter((item) => item.id !== sessionId)
      delete mockTimelines[sessionId]
      mockOutput.delete(sessionId)
      sessionListeners.forEach((listener) => listener({
        type: 'core',
        hostId: control.hostId,
        event: {
          type: 'run-removed',
          ...(control.kind === 'agent' ? { agentSessionId: control.agentSessionId } : {}),
          run: { ...control.run },
          evidence: {
            source: 'user',
            observedAt: Date.now(),
            run: { ...control.run }
          }
        }
      }))
      return undefined
    },
    onEvent: mockSessionEvents
  },
  toolkit: {
    list: async () => { throw new Error('Toolkit requires the Desktop Main owner.') },
    get: async () => { throw new Error('Toolkit requires the Desktop Main owner.') },
    add: async () => { throw new Error('Toolkit configuration requires the Desktop Main owner.') },
    update: async () => { throw new Error('Toolkit configuration requires the Desktop Main owner.') },
    remove: async () => { throw new Error('Toolkit configuration requires the Desktop Main owner.') },
    script: async () => { throw new Error('Toolkit requires the packaged official script.') },
    run: async () => { throw new Error('Toolkit execution requires the Desktop Main owner.') },
    evaluate: async () => { throw new Error('Toolkit display evaluation requires the Desktop Main owner.') },
    action: async () => { throw new Error('Toolkit action requires the Desktop Main owner.') },
    stop: async () => { throw new Error('Toolkit execution requires the Desktop Main owner.') },
    observe: () => { throw new Error('Toolkit observation requires the Desktop Main owner.') }
  },
  browser: {
    getRecoveryPreview: async () => ({ status: 'unavailable', warning: 'Historical Browser previews require the Desktop host.' }),
    historyPersistence: async () => null,
    onHistoryPersistence: () => () => {},
    onPageMenu: () => () => {},
    choosePageMenu: async () => false,
    getLastSeenFavicons: async () => ({}),
    listRetainedUploads: async () => { throw new Error('Selected-file snapshots require the Desktop Main owner.') },
    setOperatorAvatar: async () => false,
    captureInputContext: async () => { throw new Error('Browser scene capture requires the Desktop Main owner.') },
    captureInputFrame: async () => { throw new Error('Browser frame capture requires the Desktop Main owner.') },
    prepareInputSelection: async () => { throw new Error('Browser selection preparation requires the Desktop Main owner.') },
    readInputSelection: async () => { throw new Error('Browser selection observation requires the Desktop Main owner.') },
    readSelectionImage: async () => null,
    freezeInputContext: async () => { throw new Error('Browser scene provenance requires the Desktop Main owner.') },
    discardRetainedUpload: async () => { throw new Error('Selected-file cleanup requires the Desktop Main owner and local person confirmation.') },
    inspectResource: async () => null,
    restoreResource: async () => { throw new Error('Browser resource restoration requires the Desktop Main owner.') },
    listTargets: async () => ({ targets: [], coverage: 'partial', warning: 'Browser target discovery requires the Desktop Main owner.' }),
    createExternalPairing: async () => { throw new Error('External Browser connections require the Desktop Main owner.') },
    revealExternalExtension: async () => { throw new Error('External Browser connections require the Desktop Main owner.') },
    stopSharingExternal: async () => { throw new Error('External Browser connections require the Desktop Main owner.') },
    onTargetsChanged: () => () => {},
    forgetAppLinkScheme: async (scheme, expected) => {
      const next = applyAppLinkForget(mockConfig, scheme, expected)
      if (next === mockConfig) return
      mockConfig = structuredClone(next)
      for (const listener of configListeners) listener(structuredClone(mockConfig))
    },
    create: async (id, url, _workspace, rememberedProfileId, mode = 'normal', viewport = 'responsive', capsuleId) => {
      if (capsuleId !== undefined) throw Object.assign(new Error('Capsule containers require the original Desktop and Host owners.'), { code: 'CONTROL_UNAVAILABLE' })
      if (!isBrowserViewport(viewport)) throw new Error('Unknown browser viewport or invalid dimensions')
      const browser: BrowserSnapshot = {
        id,
        mode,
        navigationId: mintObjectId(),
        profileId: mode === 'private' ? null : rememberedProfileId ?? mockDefaultBrowserProfile.id,
        url: resolveBrowserAddress(url),
        title: 'New Tab',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        viewport: cloneBrowserViewport(viewport),
        error: null,
        // 预览里没有子进程，`runScript` 直接抛（见下面那条注释），所以这一位永远是 false——
        // 不是省事，是预览里确实没有任何东西能驱动它。
        driving: false,
        appLinkPrompt: null
      }
      publishMockBrowser(browser)
      return structuredClone(browser)
    },
    navigate: async (id, rawUrl) => {
      const current = requireMockBrowser(id)
      const url = resolveBrowserAddress(rawUrl)
      publishMockBrowser({ ...current, url, title: url === 'about:blank' ? 'New Tab' : new URL(url).hostname,
        error: null, navigationId: mintObjectId() })
    },
    back: async (id) => { requireMockBrowser(id) },
    forward: async (id) => { requireMockBrowser(id) },
    reload: async (id) => publishMockBrowser({ ...requireMockBrowser(id), navigationId: mintObjectId() }),
    stopLoading: async (id, navigationId) => {
      const browser = requireMockBrowser(id)
      if (browser.navigationId !== navigationId) throw new Error('The page started another navigation.')
      if (browser.loading) publishMockBrowser({ ...browser, loading: false })
    },
    zoom: async (id, step) => {
      const current = requireMockBrowser(id)
      publishMockBrowser({ ...current, zoomFactor: steppedBrowserZoom(current.zoomFactor ?? DEFAULT_BROWSER_ZOOM_FACTOR, step) })
    },
    readPageSummary: async () => { throw new Error('Page text is unavailable in the web preview.') },
    findInPage: async (id) => ({ status: 'found', navigationId: requireMockBrowser(id).navigationId, activeMatchOrdinal: 0, matches: 0 }),
    stopFindInPage: async (id) => { requireMockBrowser(id) },
    switchProfile: async (id, profileId) => {
      if (!mockBrowserProfiles.some((profile) => profile.id === profileId)) {
        throw new Error(`Unknown Browser Profile: ${profileId}`)
      }
      const browser = {
        ...requireMockBrowser(id),
        profileId,
        navigationId: mintObjectId()
      }
      publishMockBrowser(browser)
      return { id, profileId, mode: browser.mode, navigationId: browser.navigationId }
    },
    confirmProfileCreation: async () => { throw new Error('Original creation confirmation requires the connected Desktop owner.') },
    createProfileIdentity: async input => {
      if (input.operation !== 'browser.profile.create') throw new Error('This preview creates new Profiles only; other library assets require the connected Desktop owner.')
      const actor = { kind: 'user', id: 'preview-user', verified: true } as const
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(browserProfileCreationCanonical({ actor, input })))
      const requestDigest = 'sha256:' + [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('')
      const previous = mockBrowserProfileCreations.get(input.operationId)
      if (previous) {
        if (previous.receipt?.requestDigest !== requestDigest) throw new Error('This preview Profile creation operation belongs to another request.')
        return { revision: mockBrowserProfileRevision, creation: { ...previous, durability: 'confirmed' as const, confirmation: 'current-metadata-sync' as const } }
      }
      const label = input.label.trim()
      if (!label) throw new Error('Profile name cannot be empty.')
      const committedAt = Date.now(), id = mintObjectId()
      const profile: BrowserProfileSummary = { revision: mintObjectId(), id, label, createdAt: committedAt, isDefault: false, source: null }
      const creation: BrowserProfileCreationInspection = { operationId: input.operationId,
        receipt: { operationId: input.operationId, actor, action: input.operation, requestDigest, createdId: id, createdKind: 'profile', committedAt },
        current: { state: 'present', createdId: id }, durability: 'confirmed', confirmation: 'original-write' }
      mockBrowserProfiles = [...mockBrowserProfiles, profile]
      mockBrowserProfileCreations.set(input.operationId, creation)
      publishMockBrowserProfiles()
      return { revision: mockBrowserProfileRevision, creation }
    },
    inspectProfileCreation: async () => { throw new Error('Original Profile creation receipts require the connected Desktop owner.') },
    saveProxy: async () => { throw new Error('Proxy library editing needs the connected Desktop Profile owner.') },
    deleteProxy: async () => { throw new Error('Proxy library editing needs the connected Desktop Profile owner.') },
    assignProxy: async () => { throw new Error('Proxy assignment needs the connected Desktop Profile owner.') },
    listProfiles: async () => structuredClone(mockBrowserProfiles),
    readProfiles: async () => ({ revision: mockBrowserProfileRevision, sequence: mockBrowserProfileRevision, profiles: structuredClone(mockBrowserProfiles), folders: [], views: [] }),
    prepareProfileCookieImport: async () => { throw new Error('Cookie file exchange requires the connected Desktop Profile owner.') },
    importProfileCookies: async () => { throw new Error('Cookie file exchange requires the connected Desktop Profile owner.') },
    exportProfileCookies: async () => { throw new Error('Cookie file exchange requires the connected Desktop Profile owner.') },
    inspectProfileCookieFiles: async () => { throw new Error('Cookie file exchange requires the connected Desktop Profile owner.') },
    discardProfileCookieImport: async () => { throw new Error('Cookie file exchange requires the connected Desktop Profile owner.') },
    revealProfileCookieFile: async () => { throw new Error('Cookie file exchange requires the connected Desktop Profile owner.') },
    listProfileBookmarks: async () => { throw new Error('Bookmarks require the connected Desktop Profile owner.') },
    editProfileBookmark: async () => { throw new Error('Bookmarks require the connected Desktop Profile owner.') },
    importProfileBookmarks: async () => { throw new Error('Bookmarks require the connected Desktop Profile owner.') },
    exportProfileBookmarks: async () => { throw new Error('Bookmarks require the connected Desktop Profile owner.') },
    openProfileBookmark: async () => { throw new Error('Bookmarks require the connected Desktop Profile owner.') },
    listProfileExtensions: async () => { throw new Error('Extension management requires the Desktop Browser host.') },
    checkProfileExtensionUpdate: async () => { throw new Error('Extension management requires the Desktop Browser host.') },
    prepareProfileExtension: async () => { throw new Error('Extension management requires the Desktop Browser host.') },
    discardProfileExtensionReview: async () => { throw new Error('Extension management requires the Desktop Browser host.') },
    applyProfileExtension: async () => { throw new Error('Extension human review requires the Desktop Browser host.') },
    removeProfileExtension: async () => { throw new Error('Extension human review requires the Desktop Browser host.') },
    loadProfileExtension: async () => { throw new Error('Extension loading requires the Desktop Browser host.') },
    onProfilesChanged(listener) {
      mockBrowserProfileListeners.add(listener)
      return () => { mockBrowserProfileListeners.delete(listener) }
    },
    updateProfile: async (profileId, edit, expectedRevision) => {
      if (edit.tags !== undefined || edit.folderId !== undefined || edit.pinned !== undefined) throw new Error('Profile organization requires the Desktop host.')
      const current = mockBrowserProfiles.find((profile) => profile.id === profileId)
      if (!current) throw new Error(`Unknown Browser Profile: ${profileId}`)
      if (expectedRevision !== current.revision) throw Object.assign(new Error('This Profile configuration changed. Read it again and retry.'), { code: 'BROWSER_PROFILE_REVISION_CONFLICT' })
      const next: BrowserProfileSummary = { ...current, revision: mintObjectId(), ...(edit.label === undefined ? {} : { label: edit.label }) }
      if (edit.hue === null) delete next.hue
      else if (edit.hue !== undefined) next.hue = edit.hue
      if (edit.notes === '') delete next.notes
      else if (edit.notes !== undefined) next.notes = edit.notes
      // Same stored shapes as Main: only a turned-off Agent switch is kept, and the system route is absence.
      if (edit.agentAccess === false) next.agentAccess = false
      else if (edit.agentAccess === true) delete next.agentAccess
      // Parsed by the same rule as Main, so a pasted proxy line is stored as its server, never as text.
      const network = edit.network === undefined || edit.network === null ? edit.network : normalizeBrowserProfileNetwork(edit.network)
      if (network === null || network?.mode === 'system') delete next.network
      else if (network !== undefined) next.network = network
      mockBrowserProfiles = mockBrowserProfiles.map((profile) => profile.id === profileId ? next : profile)
      publishMockBrowserProfiles()
      return structuredClone(next)
    },
    setDefaultProfile: async (profileId) => {
      if (!mockBrowserProfiles.some((profile) => profile.id === profileId)) throw new Error(`Unknown Browser Profile: ${profileId}`)
      mockBrowserProfiles = mockBrowserProfiles.map((profile) => ({ ...profile, isDefault: profile.id === profileId }))
      publishMockBrowserProfiles()
    },
    // Web preview has no Main durable history owner; never present memory-only history as saved.
    listInputHistory: async () => { throw new Error('Browser input history requires the Desktop host.') },
    recordInputHistory: async () => { throw new Error('Browser input history requires the Desktop host.') },
    removeInputHistory: async () => { throw new Error('Browser input history requires the Desktop host.') },
    clearInputHistory: async () => { throw new Error('Browser input history requires the Desktop host.') },
    saveProfileView: async () => { throw new Error('Saved Profile views require the Desktop host.') },
    deleteProfileView: async () => { throw new Error('Saved Profile views require the Desktop host.') },
    bulkUpdateProfiles: async () => { throw new Error('Bulk Profile changes require the Desktop host.') },
    renameProfileFolder: async () => { throw new Error('Profile organization requires the Desktop host.') },
    deleteProfileFolder: async () => { throw new Error('Profile organization requires the Desktop host.') },
    readProfileTrash: async () => { throw new Error('Retained Profile data requires the Desktop Main owner.') },
    restoreProfile: async () => { throw new Error('Restoring original Profile data requires the Desktop Main owner.') },
    setProfileTrashRetention: async () => { throw new Error('Retention approval requires the Desktop Main Profile owner.') },
    purgeProfile: async () => { throw new Error('Permanent deletion requires the Desktop Main Profile owner.') },
    inspectProfilePurge: async () => { throw new Error('Original deletion receipts require the Desktop Main Profile owner.') },
    deleteProfile: async (profileId, approval: BrowserProfileDeleteApproval) => {
      if (approval?.kind !== 'user-confirmed' || approval.operation !== 'delete-profile' || approval.scope !== 'profile' || approval.profileId !== profileId) {
        throw Object.assign(new Error('Profile recycling requires approval for this exact Profile'), { code: 'BROWSER_DESTRUCTIVE_APPROVAL_REQUIRED' })
      }
      throw new Error('Recycling original Profile data requires the Desktop Main owner.')
    },
    inspectProfileStorage: async () => { throw new Error('Offline cache disk observations require the original Desktop Profile owner.') },
    clearProfileStorage: async () => { throw new Error('Offline cache clearing requires the original Desktop Profile owner and human confirmation.') },
    listProfileSites: async (profileId) => structuredClone(mockBrowserProfileSites.get(profileId) ?? []),
    readProfileProxySignIn: async (profileId) => mockProxySignIns.has(profileId) ? { username: mockProxySignIns.get(profileId)! } : null,
    setProfileProxySignIn: async (profileId, signIn) => { if (signIn) mockProxySignIns.set(profileId, signIn.username.trim()); else mockProxySignIns.delete(profileId); return { reconnected: true } },
    // Preview: a fixed answer through the Profile's route, so the check line can be seen without a network.
    checkProfileExit: async (profileId) => {
      if (!mockBrowserProfiles.some((profile) => profile.id === profileId)) throw new Error(`Unknown Browser Profile: ${profileId}`)
      return { status: 'reachable' as const, httpStatus: 200, latencyMs: 184, ip: '203.0.113.7' }
    },
    probeProfileNetwork: async () => { throw new Error('Protocol diagnostics require the original Desktop Profile owner.') },
    profileNetworkHistory: async () => ({ diagnostics: [], nextCursor: null }),
    clearProfileSite: async (profileId, site, approval: BrowserProfileClearSiteApproval) => {
      if (approval.kind !== 'user-confirmed' || approval.operation !== 'clear-site-data' || approval.scope !== 'profile-site' || approval.profileId !== profileId || approval.site !== site) {
        throw Object.assign(new Error('Clearing a site’s data requires your confirmation for this Profile and site.'), { code: 'BROWSER_DESTRUCTIVE_APPROVAL_REQUIRED' })
      }
      mockBrowserProfileSites.set(profileId, (mockBrowserProfileSites.get(profileId) ?? []).filter((entry) => entry.site !== site))
    },
    detectProfileImportSources: async () => structuredClone(mockBrowserImportSources),
    importProfile: async (sourceToken, label) => {
      const source = mockBrowserImportSources.find((candidate) => candidate.token === sourceToken)
      mockBrowserImportSources = mockBrowserImportSources.filter((candidate) => candidate.token !== sourceToken)
      if (!source) throw new Error('Unknown or already consumed Browser Profile import source')
      const profile: BrowserProfileSummary = {
        revision: mintObjectId(),
        id: mintObjectId(),
        label,
        createdAt: Date.now(),
        isDefault: false,
        source: {
          browserLabel: source.browserLabel,
          profileLabel: source.profileLabel,
          importedAt: Date.now(),
          importedCookies: 0,
          skippedCookies: 0
        }
      }
      mockBrowserProfiles = [...mockBrowserProfiles, profile]
      publishMockBrowserProfiles()
      return structuredClone(profile)
    },
    trafficTargets: async () => [],
    onTrafficChanged: () => () => {},
    inspectTraffic: async () => null,
    startTraffic: async () => { throw new Error('Traffic recording requires the desktop host.') },
    stopTraffic: async () => { throw new Error('Traffic recording requires the desktop host.') },
    exportTraffic: async () => null,
    openDevTools: async () => {},
    setViewport: async (id, viewport: BrowserViewport) => {
      const current = requireMockBrowser(id)
      if (!isBrowserViewport(viewport)) throw new Error('Unknown browser viewport or invalid dimensions')
      publishMockBrowser({ ...current, viewport: cloneBrowserViewport(viewport) })
    },
    captureScreenshot: async (id) => ({
      browserId: id,
      navigationId: requireMockBrowser(id).navigationId,
      source: { url: requireMockBrowser(id).url, title: requireMockBrowser(id).title, viewport: null, viewportWarning: 'This is a preview image; a live CSS viewport is unavailable.' },
      image: {
        mimeType: 'image/png',
        dataUrl: `data:image/png;base64,${MOCK_SCREENSHOT_BASE64}`,
        width: 1,
        height: 1,
        byteLength: 70
      }
    }),
    // Web 预览里没有真页面也没有子进程。**不能返回一个假的"跑完了"**——那会让 Agent 以为它的程序
    // 执行过了。与上面 captureScreenshot 抛"requires the desktop app"同一条理由。
    runScript: async () => { throw new Error('Driving a Browser requires the desktop app.') },
    checkOutcomeFields: async () => { throw new Error('Field verification requires the desktop app.') },
    verifyOutcome: async () => { throw new Error('Recorded verification requires the desktop app.') },
    startDemonstration: async () => { throw new Error('Recording a human demonstration requires the desktop app.') },
    stopDemonstration: async () => ({ draft: null, warning: 'Human demonstration recording requires the desktop app.' }),
    listDemonstrations: async () => ({ drafts: [], warning: 'Saved human demonstrations require the desktop app.' }),
    inspectDemonstration: async () => { throw new Error('Saved human demonstrations require the desktop app.') },
    discardDemonstration: async () => { throw new Error('Removing recordings requires the desktop app.') },
    getDemonstration: async () => ({ draft: null, warning: 'Saved human demonstrations require the desktop app.' }),
    getTaskAssets: async () => ({ assets: [], runs: [], warning: 'Saved Browser tasks require the desktop app.' }),
    prepareAgentWorkspace: async () => { throw new Error('Browser execution directory preparation requires the original desktop Host.') },
    controlTask: async () => { throw new Error('Browser task control requires the desktop app.') },
    importTaskAsset: async () => { throw new Error('Browser task assets require the desktop app.') },
    inspectTaskAssetCreation: async () => { throw new Error('Original task creation receipts require the desktop app.') },
    saveTaskAssetDraft: async () => { throw new Error('Browser task assets require the desktop app.') },
    saveTaskAssetVersion: async () => { throw new Error('Browser task assets require the desktop app.') },
    locateTaskAssetStep: async () => { throw new Error('Browser task assets require the desktop app.') },
    runTaskBatch: async () => { throw new Error('Browser task batches require the desktop app.') },
    stopTaskBatch: async () => { throw new Error('Browser task batches require the desktop app.') },
    runTaskParallel: async () => { throw new Error('Parallel task admission requires the original Desktop owner.') },
    stopTaskParallel: async () => { throw new Error('Stopping a parallel task requires its original Desktop owner.') },
    continueTaskParallelTarget: async () => { throw new Error('Continuing an original target requires its Desktop owner.') },
    inspectTaskParallel: async () => { throw new Error('Original parallel task progress requires the Desktop owner.') },
    listTaskParallel: async () => { throw new Error('Original parallel task history requires the Desktop owner.') },
    runTaskAsset: async () => { throw new Error('Browser task assets require the desktop app.') },
    stopTaskAsset: async () => { throw new Error('Browser task assets require the desktop app.') },
    listOperationHistory: async () => [],
    // 查不到是一次成功的回答（`null`），不是错误——Web 预览里没有 journal，所以每个 id 都查不到。
    // 与 `runScript` 抛"requires the desktop app"不同：那条抛是因为**谎称跑过了**会误导 Agent，
    // 而"这条操作我这儿没有"本来就是这条入口的合法答案之一。
    getOperation: async () => null,
    getStepEvidence: async (operationId, sequence) => ({ operationId, sequence, status: 'unavailable', items: [], warning: 'Recorded Browser evidence requires the desktop app.' }),
    readStepResult: async () => { throw new Error('Recorded Browser results require the desktop app.') },
    // 同上：没有在飞的操作可停，答"没有这条"而不是抛。取消一个不存在的操作在真实实现里也是
    // 幂等成功答 null（RED-LINES 第 2 类：我们查不到 ≠ Browser 坏了）。
    stopOperationById: async () => null,
    replayPlan: async () => null,
    takeControl: async (id) => { requireMockBrowser(id) },
    returnControl: async (id) => {
      const { navigationId, control } = requireMockBrowser(id)
      return { id, navigationId, ...(control ? { control: structuredClone(control) } : {}) }
    },
    runReplay: async () => { throw new Error('Browser replay requires the desktop app.') },
    selectElement: async () => null,
    // Web 预览里没有主进程，也就没有真的 shell.openExternal 可走。抛而不是默默返回：
    // 悄悄什么都不做，看起来和「点了 Open 但那个 app 没装」一模一样。
    answerAppLink: async () => { throw new Error('App links are not available in Web Preview') },
    answerSitePermission: async () => { throw new Error('Site permission decisions require the original trusted Desktop surface.') },
    forgetSitePermission: async () => { throw new Error('Site permission decisions require the original trusted Desktop surface.') },
    retrySitePermissions: async () => { throw new Error('Site permissions require the original Desktop Browser.') },
    answerCertificate: async () => { throw new Error('Certificate decisions require the original Desktop Browser.') },
    cancelElementSelection: async () => {},
    setAnnotationMarkers: async () => {},
    registerPresentation: async () => { throw new Error('Native Browser presentation requires the desktop app.') },
    updatePresentation: async () => { throw new Error('Native Browser presentation requires the desktop app.') },
    removePresentation: async () => { throw new Error('Native Browser presentation requires the desktop app.') },
    armPresentationCapture: async () => { throw new Error('Native Browser presentation requires the desktop app.') },
    ackPresentationCapture: async () => { throw new Error('Native Browser presentation requires the desktop app.') },
    activatePresentation: async () => { throw new Error('Native Browser presentation requires the desktop app.') },
    onPresentationEvent: () => () => {},
    onPageKey: () => () => {},
    release: async (id, navigationId) => ({ browserId: id, navigationId, status: 'unknown', reasons: ['owner-unavailable'] }),
    restore: async (id, input) => {
      if (!isBrowserViewport(input.viewport)) throw new Error('Unknown browser viewport or invalid dimensions')
      const current = mockBrowsers.get(id)
      if (input.liveOnly) {
        if (!current) throw new Error('The original page is no longer active. Its address was not reopened.')
        return structuredClone(current)
      }
      if (!current) {
        const browser: BrowserSnapshot = {
          id,
          mode: input.mode ?? 'normal',
          navigationId: mintObjectId(),
          profileId: input.profileId,
          url: 'about:blank',
          title: 'New Tab',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          viewport: cloneBrowserViewport(input.viewport),
          error: null,
          driving: false,
          appLinkPrompt: null
        }
        publishMockBrowser(browser)
        return structuredClone(browser)
      }
      const browser = {
        ...current,
        navigationId: mintObjectId(),
        profileId: input.profileId,
        url: current.url,
        viewport: cloneBrowserViewport(input.viewport)
      }
      publishMockBrowser(browser)
      return structuredClone(browser)
    },
    close: async (id) => {
      if (!mockBrowsers.delete(id)) return
      browserListeners.forEach((listener) => listener({ type: 'closed', id }))
    },
    onEvent(listener) {
      browserListeners.add(listener)
      return () => browserListeners.delete(listener)
    }
  }
}

// The web preview hands Profile results through the same envelope as the real preload and the same unwrap,
// so a preview refusal reaches components with exactly the code a Desktop refusal carries.
{
  const plain = mockApi.browser
  const wrapped = Object.fromEntries(BROWSER_PROFILE_RESULT_METHODS.map(name => [name,
    (...args: unknown[]) => ipcResult(() => (plain[name] as (...values: unknown[]) => Promise<unknown>)(...args))]))
  mockApi.browser = unwrapIpcResultMethods<AgentMuxDesktopApi['browser'], typeof BROWSER_PROFILE_RESULT_METHODS[number]>({ ...plain, ...wrapped } as never, BROWSER_PROFILE_RESULT_METHODS)
}

export function createRendererSpatialApi(preload: AgentMuxPreloadApi['spatial']): AgentMuxDesktopApi['spatial'] {
  return unwrapIpcResultMethods<AgentMuxDesktopApi['spatial'], 'openAgent' | 'commit'>(preload, ['openAgent', 'commit'])
}

/** Preserve typed Host refusals across both Electron invoke and contextBridge. */
export function createRendererScheduleApi(preload: AgentMuxPreloadApi['schedule']): AgentMuxDesktopApi['schedule'] {
  return unwrapIpcResultMethods<AgentMuxDesktopApi['schedule'], ScheduleWrite>(preload,
    ['create', 'subscribe', 'editOccurrence', 'pause', 'resume', 'cancel'])
}

export function createRendererGoalApi(preload: AgentMuxPreloadApi['goals']): AgentMuxDesktopApi['goals'] {
  return { ...preload, execute: request => preload.execute(request).then(unwrapSessionInputOperationResult) }
}

function requireDesktopApi(): AgentMuxDesktopApi {
  if (!window.agentmux) throw new Error('AgentMux preload API is unavailable')
  const preload: AgentMuxPreloadApi = window.agentmux
  return {
    ...preload,
    goals: createRendererGoalApi(preload.goals),
    topics: { call: (method, params) => preload.topics.call(method, params).then(unwrapIpcResult) },
    spatial: createRendererSpatialApi(preload.spatial),
    schedule: createRendererScheduleApi(preload.schedule),
    automation: {
      call: (method, input) => preload.automation.call(method, input).then(unwrapIpcResult),
      workspace: (hostId, method, input, original) => preload.automation.workspace(hostId, method, input, original).then(unwrapIpcResult)
    },
    userContext: {
      onChange: preload.userContext.onChange,
      async saveResource(target, name, progress, signal, document) {
        if (signal.aborted) return { status: 'cancelled' }
        const token = mintObjectId()
        const cancel = () => { void preload.userContext.cancelSave(token).catch(() => {}) }
        signal.addEventListener('abort', cancel, { once: true })
        try { return unwrapIpcResult(await preload.userContext.saveResource(token, target, name, progress, document)) }
        finally { signal.removeEventListener('abort', cancel) }
      },
      configureAccount: input => preload.userContext.configureAccount(input).then(unwrapIpcResult),
      openDefaultFolder: () => preload.userContext.openDefaultFolder().then(unwrapIpcResult),
      call: (method, input) => preload.userContext.call(method, input).then(unwrapIpcResult)
    },
    moteGroup: { call: (method, input) => preload.moteGroup.call(method, input).then(unwrapIpcResult) },
    toolkit: createToolkitConfigurationApi(preload.toolkit),
    applications: { call: async (method, params) => unwrapSessionInputOperationResult(await preload.applications.call(method, params)) },
    conversation: createConversationReadApi(preload.conversation),
    sourceFiles: createRendererSourceFiles(preload.sourceFiles),
    spaceMounts: createRendererSpaceMount(preload.spaceMounts),
    nodePublishing: createRendererNodePublishing(preload.nodePublishing),
    mesh: createRendererMeshNetwork(preload.mesh),
    hostRoutes: createRendererHostRoutes(preload.hostRoutes),
    hosts: { ...preload.hosts, agentResources: createRendererHostAgentResources(preload.hosts.agentResources), home: createRendererHostObservation(preload.hosts.home), inspect: createRendererHostObservation(preload.hosts.inspect), network: createRendererHostObservation(preload.hosts.network) },
    landmarks: createConversationLandmarksApi({
      list: (...args) => preload.landmarks.list(...args).then(unwrapSessionObservationResult),
      apply: (...args) => preload.landmarks.apply(...args).then(unwrapSessionObservationResult)
    }),
    notebooks: { ...preload.notebooks, ...createRendererNotebookObservation(preload.notebooks) },
    scratch: { ...preload.scratch, listTopics: async workspaceId => {
      const result = await preload.scratch.listTopics(workspaceId)
      // Normalize only after the real bridge. Array custom fields are dropped
      // by contextBridge, so the transport carries them in an explicit envelope.
      return Object.assign(result.topics, result.issues.length ? { issues: result.issues } : {})
    } },
    control: createRendererControlApi(preload.control),
    workbenchClose: { call: (method, input) => preload.workbenchClose.call(method, input).then(unwrapIpcResult) },
    storageRetention: unwrapIpcResultMethods<AgentMuxDesktopApi['storageRetention'], keyof AgentMuxDesktopApi['storageRetention']>(preload.storageRetention, ['inspect', 'preview', 'apply']),
    workbenchRecovery: unwrapIpcResultMethods<AgentMuxDesktopApi['workbenchRecovery'], keyof AgentMuxDesktopApi['workbenchRecovery']>(preload.workbenchRecovery, ['inspect', 'prepare', 'apply', 'check', 'rebuild', 'signingInspect', 'signingReplace']),
    browser: {
      ...unwrapIpcResultMethods<AgentMuxDesktopApi['browser'], typeof BROWSER_PROFILE_RESULT_METHODS[number]>(preload.browser as never, BROWSER_PROFILE_RESULT_METHODS),
      runScript: (...args) => preload.browser.runScript(...args).then(unwrapBrowserRunResult)
    },
    search: { query: createRendererSearchRead((input, context) => preload.search.query(input, context)) },
    sessions: {
      ...preload.sessions,
      setConfiguration: (...args) => preload.sessions.setConfiguration(...args).then(unwrapSessionInputOperationResult),
      recover: createRendererSessionRecovery(preload.sessions.recover),
      attach: (...args) => preload.sessions.attach(...args).then(unwrapSessionObservationResult),
      refreshAttachment: (...args) => preload.sessions.refreshAttachment(...args).then(unwrapSessionObservationResult),
      replay: (...args) => preload.sessions.replay(...args).then(unwrapSessionObservationResult),
      restart: (...args) => preload.sessions.restart(...args).then(unwrapSessionObservationResult),
      stop: (...args) => preload.sessions.stop(...args).then(unwrapSessionStopReply),
      inspectStop: (...args) => preload.sessions.inspectStop(...args).then(unwrapSessionObservationResult),
      controlContinuity: (...args) => preload.sessions.controlContinuity(...args).then(unwrapSessionObservationResult),
      write: (...args) => preload.sessions.write(...args).then(result => { unwrapSessionInputWriteResult(result) }),
      paste: (...args) => preload.sessions.paste(...args).then(result => { unwrapSessionInputWriteResult(result) }),
      submitPrompt: (...args) => preload.sessions.submitPrompt(...args).then(unwrapSessionInputWriteResult),
      inspectInput: (...args) => preload.sessions.inspectInput(...args).then(unwrapSessionInputOperationResult),
      inspectSubmission: (...args) => preload.sessions.inspectSubmission(...args).then(unwrapSessionInputOperationResult),
      stopInputWaiting: (...args) => preload.sessions.stopInputWaiting(...args).then(unwrapSessionInputOperationResult),
      rejoinInputWaiting: (...args) => preload.sessions.rejoinInputWaiting(...args).then(unwrapSessionInputOperationResult),
      observeHistory: createRendererHistoryObservation(preload.sessions.observeHistory),
      readHistory: createRendererHistoryRead(preload.sessions.readHistory),
      readUsage: createRendererUsageRead(preload.sessions.readUsage),
      inspectRecord: createRendererRecordInspect(preload.sessions.inspectRecord),
      deleteRecord: createRendererRecordDelete(preload.sessions.deleteRecord),
      onEvent: createRendererSessionEvents(preload.sessions.onEvent, (hostId, runId, active) => {
        void preload.sessions.setTerminalEventDemand(hostId, runId, active).catch(error => {
          console.error('Failed to update terminal output observation', error)
        })
      })
    }
  }
}

export const api = __AGENTMUX_WEB_PREVIEW__ ? mockApi : requireDesktopApi()

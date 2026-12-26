import { createPreloadSourceFiles } from './source-files'
import { BROWSER_PAGE_MENU_CHANNEL, type BrowserPageMenuEvent } from '../shared/browser-page-menu'
import { unwrapIpcResult } from '../shared/ipc-result'
import { createPreloadHostRoutes } from './host-routes'
import { createPreloadSpaceMount } from './space-mount'
import { executeRendererCache } from './renderer-cache'
import { createExecutionBindingApi } from './execution-binding'
import { unwrapSessionInputOperationResult } from '../shared/session-input-result.js'
import { mintObjectId } from '@agentmux/core/object-id'
import { createUserContextObserver, createContextSave } from './user-context'
import { createPreloadConversationRead } from './conversation-read'
import { WORKBENCH_WINDOW_REQUEST, WORKBENCH_WINDOW_RESPONSE, WORKBENCH_WINDOW_CHANGED } from '../shared/workbench-windows'
import { createPreloadNotebookObservation } from './notebook-observation'
import { readInputObservation } from '@agentmux/core/control'
import type { BrowserResultArtifactChunk, BrowserResultReadOptions } from '@agentmux/browser/model'
import type { BrowserTaskAssetRunInput, BrowserTaskContent, BrowserTaskBatchInput } from '../shared/browser-task-assets'
import { NATIVE_BROWSER_VISIBILITY_CHANNEL, NATIVE_BROWSER_INPUT_CHANNEL, NATIVE_OVERLAY_WARNING_CHANNEL } from '../shared/contracts'
import type { ContinuousProgressLoop, ContinuousProgressTarget } from '@agentmux/core'
import type { DesktopControlRequest } from '../shared/contracts'
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
let workbenchWriteRevision = 0
let workbenchHydration: string | undefined
import { THEME_BOOTSTRAP_CHANNEL, type ThemeBootstrap } from '../shared/theme-bootstrap'
import { projectInitialTheme } from './theme-bootstrap'
import { NATIVE_OVERLAY_FOCUS_CHANNEL, sameNativeOverlayDocument } from '../shared/native-overlay'
import { unwrapSessionReopenResult } from '../shared/session-reopen-result'
import { unwrapSessionAgentLaunchResult, unconfirmedSessionAgentLaunch } from '../shared/session-agent-launch-result'
import { unwrapSessionLaunchResult } from '../shared/session-launch-result'
import { sessionObservationResult } from '../shared/session-observation-result'
import { TERMINAL_BATCH_CHANNEL } from '../shared/terminal-batch'
import type { AgentExecutorId, AgentMuxControlRequest, AgentMuxRunInputData, AgentMuxAgentWriteInput, AgentSessionHistoryPageOptions } from '@agentmux/core'
import {
  AGENT_ATTENTION_ACTIVATE_CHANNEL,
  BROWSER_EVENT_CHANNEL,
  BROWSER_PAGE_KEY_CHANNEL,
  BROWSER_PRESENTATION_EVENT_CHANNEL,
  BROWSER_TRAFFIC_CHANGED_CHANNEL,
  CONFIG_CHANGED_CHANNEL,
  CONNECTION_METADATA_CHANGED_CHANNEL, CONNECTION_METADATA_OBSERVATION_CHANNEL,
  CONTROL_CANCEL_CHANNEL,
  CONTROL_REQUEST_CHANNEL,
  CONTROL_RESPONSE_CHANNEL,
  TOOLKIT_CHANGED_CHANNEL,
  TOOLKIT_ENDED_CHANNEL,
  SESSION_EVENT_CHANNEL,
  SESSION_HISTORY_OBSERVATION_CHANNEL,
  WINDOW_RESIZE_EVENT_CHANNEL,
  WORKSPACE_FILE_INVALIDATED_CHANNEL,
  ZOOM_COMMAND_CHANNEL
} from '../shared/contracts.js'
import { withStopTimeout, sessionRestartTimeoutError } from '../shared/session-stop-timeout.js'
import type {
  AgentAttentionNotifyInput,
  AgentLaunchInput,
  AgentMuxPreloadApi,
  AgentSessionControl,
  AppConfig,
  BrowserPresentationGeometry,
  BrowserPresentationRegistration,
  BrowserPresentationCaptureAck,
  BrowserPresentationActivation,
  BrowserPresentationEvent,
  BrowserPageKeyEvent,
  BrowserEvent,
  BrowserOperation,
  BrowserStepEvidenceRead,
  BrowserReplayPlan,
  BrowserPng,
  BrowserProfileClearSiteApproval, BrowserProfileDeleteApproval, BrowserProfileEdit,
  BrowserInputHistoryTarget,
  BrowserInputHistoryScope,
  BrowserRestoreInput,
  BrowserViewport,
  ZoomCommand,
  CreateWorktreeForBranchInput,
  RunFanOutInput,
  KeepOneOfFanOutInput,
  DesktopControlCancellation,
  DesktopControlResponse,
  HostConfig,
  RemoveWorktreeInput,
  RuntimeEvent,
  SessionHistoryObservationEvent,
  SessionHistoryObservationReady,
  SessionControl,
  TerminalLaunchInput,
  WorkspaceFileInvalidated,
  WorkspaceFileWriteInput,
  WindowResizeEvent
} from '../shared/contracts.js'
import type {
  CreatePullRequestInput,
  GitHistoryInput,
  GitBranchCompareInput,
  GitBranchDiffDescriptor,
  GitPullStrategy,
  GitDiscardReview,
  GitDiscardTarget,
  GitPushOptions,
  GitRemoteOptions
} from '../shared/git-contracts.js'

const initialTheme: ThemeBootstrap | null = process.isMainFrame ? (() => {
  try {
    const snapshot = ipcRenderer.sendSync(THEME_BOOTSTRAP_CHANNEL) as ThemeBootstrap | undefined
    if (snapshot?.status === 'available' || snapshot?.status === 'unavailable') return snapshot
    return { status: 'unavailable' as const, message: 'The original Main did not confirm this window’s initial theme. Saved appearance preferences are kept.' }
  } catch (cause) {
    return { status: 'unavailable' as const, message: 'Initial appearance could not be read. Saved preferences and the workspace are kept. ' + (cause instanceof Error ? cause.message : String(cause)) }
  }
})() : null
projectInitialTheme(initialTheme)

const api: AgentMuxPreloadApi = {
  sourceFiles: createPreloadSourceFiles(ipcRenderer),
  spaceMounts: createPreloadSpaceMount(ipcRenderer),
  hostRoutes: createPreloadHostRoutes(ipcRenderer),
  clientIncidents: {
    open: () => ipcRenderer.invoke('clientIncidents:open'),
    report: (token, report) => ipcRenderer.invoke('clientIncidents:report', token, report)
  },
  conversation: createPreloadConversationRead(ipcRenderer),
  executeRendererCache,
  waitForTerminalBatch: delayMs => ipcRenderer.invoke(TERMINAL_BATCH_CHANNEL, delayMs),
  performance: {
    storage: action => ipcRenderer.invoke('metrics:storage', action),
    inspectCache: input => ipcRenderer.invoke('metrics:inspectCache', input),
    reclaimCache: input => ipcRenderer.invoke('metrics:reclaimCache', input),
    captureHeapSnapshot: input => ipcRenderer.invoke('metrics:captureHeapSnapshot', input),
    inspectHeapSnapshot: input => ipcRenderer.invoke('metrics:inspectHeapSnapshot', input),
    saveHeapSnapshot: input => ipcRenderer.invoke('metrics:saveHeapSnapshot', input),
    revealHeapSnapshot: input => ipcRenderer.invoke('metrics:revealHeapSnapshot', input),
    openHeapDevTools: input => ipcRenderer.invoke('metrics:openHeapDevTools', input),
    inspectAnimations: input => ipcRenderer.invoke('metrics:inspectAnimations', input),
    captureAllocations: input => ipcRenderer.invoke('metrics:captureAllocations', input),
    captureScene: input => ipcRenderer.invoke('metrics:captureScene', input),
    inspectScene: input => ipcRenderer.invoke('metrics:inspectScene', input),
    captureProfile: input => ipcRenderer.invoke('metrics:captureProfile', input),
    captureTrace: input => ipcRenderer.invoke('metrics:captureTrace', input)
  },
  search: {
    query: async (input, context) => {
      const token = mintObjectId()
      const pending = ipcRenderer.invoke('search:query', token, input)
      const release = context?.onAbort?.(() => { void ipcRenderer.invoke('search:cancel', token).catch(() => {}) })
      try { return await pending } finally { release?.() }
    }
  },
  readRendererMemory() {
    const sampledAt = Date.now()
    let creationTime: number | null = null
    try { creationTime = process.getCreationTime() } catch { /* Identity remains explicitly unknown. */ }
    try {
      const heap = process.getHeapStatistics()
      return { process: { pid: process.pid, creationTime }, memory: { sampledAt, scope: 'renderer-v8-isolate',
        heap: { usedHeapKib: heap.usedHeapSize, totalHeapKib: heap.totalHeapSize,
          physicalHeapKib: heap.totalPhysicalSize, heapLimitKib: heap.heapSizeLimit }, unavailable: null } }
    } catch {
      return { process: { pid: process.pid, creationTime }, memory: { sampledAt, scope: 'renderer-v8-isolate',
        heap: null, unavailable: 'Renderer V8 heap observation is unavailable.' } }
    }
  },
  capsules: { call: async (method, params) => unwrapSessionInputOperationResult(await ipcRenderer.invoke('capsules:call', method, params)) },
  capsulePages: { call: async (browserId, method, params) => unwrapSessionInputOperationResult(await ipcRenderer.invoke('capsules:page', browserId, method, params)) },
  capsuleRuntime: { call: async (method, params) => unwrapSessionInputOperationResult(await ipcRenderer.invoke('capsules:call', method, params)) },
  capsuleReplies: { confirm: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('capsules:reply', input)) },
  agentLearning: {
    call: async (method, input) => unwrapSessionInputOperationResult(await ipcRenderer.invoke('agentLearning:call', method, input)),
    confirm: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('agentLearning:confirm', input))
  },
  notesStorage: {
    inspect: operationId => ipcRenderer.invoke('notesStorage:inspect', operationId),
    change: input => ipcRenderer.invoke('notesStorage:change', { operationId: input.operationId, expectedDirectory: input.expectedDirectory, directory: input.directory }),
    onChange: listener => { const receive = (_event: unknown, snapshot: import('@agentmux/core/notebook-store').NotesStorageInspection) => listener(snapshot); ipcRenderer.on('notesStorage:changed', receive); return () => ipcRenderer.removeListener('notesStorage:changed', receive) }
  },
  landmarks: {
    list: input => ipcRenderer.invoke('conversationLandmarks:list', input),
    apply: input => ipcRenderer.invoke('conversationLandmarks:apply', input)
  },
  notebooks: {
    ...createPreloadNotebookObservation((channel, ...values) => ipcRenderer.invoke(channel, ...values)),
    actor: () => ipcRenderer.invoke('notebook:actor'),
    read: () => ipcRenderer.invoke('notebook:read'),
    readLibrary: () => ipcRenderer.invoke('notebook:readLibrary'),
    inspectCopyOperation: id => ipcRenderer.invoke('notebook:inspectCopyOperation', id),
    apply: async input => unwrapIpcResult<import('@agentmux/core/notebook-catalog').NotebookState>(await ipcRenderer.invoke('notebook:apply', input)),
    onChange: listener => {
      const receive = (_event: unknown, event: import('@agentmux/core/notebook-catalog').NotebookObservation) => listener(event)
      ipcRenderer.on('notebook:changed', receive)
      return () => ipcRenderer.removeListener('notebook:changed', receive)
    }
  },
  spatial: {
    owner: (...args) => ipcRenderer.invoke('spatial:owner', ...args),
    ensureLink: input => ipcRenderer.invoke('spatial:ensureLink',input),
    openAgent: (...args) => ipcRenderer.invoke('spatial:openAgent', ...args),
    inspectOperation: (...args) => ipcRenderer.invoke('spatial:inspectOperation', ...args),
    read:()=>ipcRenderer.invoke('spatial:read'),
    commit:input=>ipcRenderer.invoke('spatial:commit',input),
    renameLabel:input=>ipcRenderer.invoke('spatial:renameLabel',input),
    retainLabels:values=>ipcRenderer.invoke('spatial:retainLabels',values),
    confirmNameCommit:operationId=>ipcRenderer.invoke('spatial:confirmNameCommit',operationId),
    nameHistory:input=>ipcRenderer.invoke('spatial:nameHistory',input),
    onChange:listener=>{const receive=(_event:unknown,state:import('@agentmux/core/spatial-graph').AgentMuxSpatialState)=>listener(state);ipcRenderer.on('spatial:changed',receive);return ()=>ipcRenderer.removeListener('spatial:changed',receive)}
  },
  config: {
    configureChannelHeader: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('config:configureChannelHeader', input)),
    configureGoalsCommonActions: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('config:configureGoalsCommonActions', input)),
    get: () => ipcRenderer.invoke('config:get'),
    save: async (config: AppConfig, expected: AppConfig) => unwrapSessionInputOperationResult(await ipcRenderer.invoke('config:save', config, expected)),
    onChange: (listener) => {
      const receive = (_event: unknown, config: AppConfig) => listener(config)
      ipcRenderer.on(CONFIG_CHANGED_CHANNEL, receive)
      return () => ipcRenderer.removeListener(CONFIG_CHANGED_CHANNEL, receive)
    }
  },
  mesh: { call: async (method, params, context) => {
    const token = mintObjectId(), pending = ipcRenderer.invoke('mesh:call', token, method, params, context?.expectedOwner, context?.separateRuntimeId)
    const release = context?.onAbort?.(() => { void ipcRenderer.invoke('mesh:cancel', token).catch(() => {}) })
    try { return await pending } finally { release?.() }
  } },
  nodePublishing: { deviceLocation: async (link, context) => {
    const token = mintObjectId(), pending = ipcRenderer.invoke('nodePublishing:deviceLocation', token, link)
    const release = context?.onAbort?.(() => { void ipcRenderer.invoke('nodePublishing:cancel', token).catch(() => {}) })
    try { return await pending } finally { release?.() }
  }, readDevice: async (request, context) => {
    const token = mintObjectId(), pending = ipcRenderer.invoke('nodePublishing:readDevice', token, request)
    const release = context?.onAbort?.(() => { void ipcRenderer.invoke('nodePublishing:cancel', token).catch(() => {}) })
    try { return await pending } finally { release?.() }
  }, call: async (method, params, context) => {
    const token = mintObjectId(), pending = ipcRenderer.invoke('nodePublishing:call', token, method, params)
    const release = context?.onAbort?.(() => { void ipcRenderer.invoke('nodePublishing:cancel', token).catch(() => {}) })
    try { return await pending } finally { release?.() }
  }, owner: async (target, method, params, context) => {
    const token = mintObjectId(), pending = ipcRenderer.invoke('nodePublishing:owner', token, target, method, params)
    const release = context?.onAbort?.(() => { void ipcRenderer.invoke('nodePublishing:cancel', token).catch(() => {}) })
    try { return await pending } finally { release?.() }
  } },
  hosts: {
    recoveryActivity: (hostId, window) => ipcRenderer.invoke('hosts:recoveryActivity', hostId, window),
    configureTailcat: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('hosts:configureTailcat', input)),
    prepareTailcatKey: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('hosts:prepareTailcatKey', input)),
    agentResources: async (host, kind, expectedRuntimeId, context) => {
      const token = mintObjectId()
      const pending = ipcRenderer.invoke('hosts:agentResources', token, host, kind, expectedRuntimeId)
      const release = context?.onAbort?.(() => { void ipcRenderer.invoke('hosts:cancelInspect', token).catch(() => {}) })
      try { return await pending } finally { release?.() }
    },
    home: async (host, context) => {
      const token = mintObjectId()
      const pending = ipcRenderer.invoke('hosts:home', token, host)
      const release = context?.onAbort?.(() => { void ipcRenderer.invoke('hosts:cancelInspect', token).catch(() => {}) })
      try { return await pending } finally { release?.() }
    },
    network: async (host, context) => {
      const token = mintObjectId()
      const pending = ipcRenderer.invoke('hosts:network', token, host)
      const release = context?.onAbort?.(() => { void ipcRenderer.invoke('hosts:cancelInspect', token).catch(() => {}) })
      try { return await pending } finally { release?.() }
    },
    inspect: async (host, context) => {
      const token = mintObjectId()
      const pending = ipcRenderer.invoke('hosts:inspect', token, host)
      const release = context?.onAbort?.(() => { void ipcRenderer.invoke('hosts:cancelInspect', token).catch(() => {}) })
      try { return await pending } finally { release?.() }
    },
    check: (host: HostConfig) => ipcRenderer.invoke('hosts:check', host),
    creationTrust: host => ipcRenderer.invoke('hosts:creationTrust', host),
    trustCreationSource: (host, expected) => ipcRenderer.invoke('hosts:trustCreationSource', host, expected),
    messageTrust: host => ipcRenderer.invoke('hosts:messageTrust', host),
    trustMessageSource: (host, expected, direction) => ipcRenderer.invoke('hosts:trustMessageSource', host, expected, direction),
    installCheck: (host: HostConfig) => ipcRenderer.invoke('hosts:installCheck', host),
    install: (host: HostConfig, expected: import('@agentmux/core').RemoteCoreInstallExpected, operationId: string) => ipcRenderer.invoke('hosts:install', host, expected, operationId),
    installInspect: (host: HostConfig, operationId: string) => ipcRenderer.invoke('hosts:installInspect', host, operationId),
    upgradeCheck: (host: HostConfig) => ipcRenderer.invoke('hosts:upgradeCheck', host),
    upgrade: (host: HostConfig, expected: import('@agentmux/core').RemoteCoreUpgradeExpected, operationId: string) => ipcRenderer.invoke('hosts:upgrade', host, expected, operationId),
    upgradeInspect: (host: HostConfig, operationId: string) => ipcRenderer.invoke('hosts:upgradeInspect', host, operationId),
    upgradeReconnect: (host: HostConfig, operationId: string) => ipcRenderer.invoke('hosts:upgradeReconnect', host, operationId)
  },
  applications: {
    call: (method, params) => ipcRenderer.invoke('applications:call', method, params)
  },
  connections: {
    hostingTarget: hostId => ipcRenderer.invoke('connections:hostingTarget', hostId),
    onMetadataChanged: (listener, observation, target) => {
      const watchId = mintObjectId()
      let live = true
      const receive = (_event: unknown, value: { watchId: string; change: import('@agentmux/core/connections').ChannelMetadataChange }) => { if (live && value?.watchId === watchId) listener(value.change) }
      const observed = (_event: unknown, value: { watchId: string; state: unknown }) => { if (live && value?.watchId === watchId && (value.state === 'ready' || value.state === 'unavailable')) observation?.(value.state) }
      ipcRenderer.on(CONNECTION_METADATA_CHANGED_CHANNEL, receive)
      ipcRenderer.on(CONNECTION_METADATA_OBSERVATION_CHANNEL, observed)
      void ipcRenderer.invoke('connections:metadataStart', watchId, target).catch(() => { if (live) observation?.('unavailable') })
      return () => {
        live = false
        ipcRenderer.removeListener(CONNECTION_METADATA_CHANGED_CHANNEL, receive)
        ipcRenderer.removeListener(CONNECTION_METADATA_OBSERVATION_CHANNEL, observed)
        void ipcRenderer.invoke('connections:metadataStop', watchId).catch(() => {})
      }
    },
    call: async (method, params, target) => unwrapSessionInputOperationResult(await ipcRenderer.invoke('connections:call', method, params, ...(target === undefined ? [] : [target]))),
    storeCredential: (input, target) => ipcRenderer.invoke('connections:storeCredential', input, ...(target === undefined ? [] : [target])),
    identifyCredential: (input, target) => ipcRenderer.invoke('connections:identifyCredential', input, ...(target === undefined ? [] : [target])),
    inspectCredential: (operationId, target) => ipcRenderer.invoke('connections:inspectCredential', operationId, ...(target === undefined ? [] : [target]))
  },
  deviceManagement: {
    link: (params) => ipcRenderer.invoke('deviceManagement:link', params),
    ls: (params) => ipcRenderer.invoke('deviceManagement:ls', params),
    revoke: (params) => ipcRenderer.invoke('deviceManagement:revoke', params)
  },
  workspaces: {
    appearance: (id: string) => ipcRenderer.invoke('workspaces:appearance', id),
    chooseLocalFolder: document => ipcRenderer.invoke('workspaces:chooseLocalFolder', document),
    rebindLocalFolder: (workspaceId, document) => ipcRenderer.invoke('workspaces:rebindLocalFolder', workspaceId, document),
    checkLocalFolder: workspaceId => ipcRenderer.invoke('workspaces:checkLocalFolder', workspaceId),
    projectBackups: input => ipcRenderer.invoke('workspaces:projectBackups', input),
    migrateProjects: input => ipcRenderer.invoke('workspaces:migrateProjects', input),
    add: input => ipcRenderer.invoke('workspaces:add', input),
    addFromFile: (location, expected) => ipcRenderer.invoke('workspaces:addFromFile', location, expected),
    listBranches: (workspaceId: string) => ipcRenderer.invoke('workspaces:listBranches', workspaceId),
    openBranch: (workspaceId, branch, expected) =>
      ipcRenderer.invoke('workspaces:openBranch', workspaceId, branch, expected),
    createWorktreeForBranch: (input: CreateWorktreeForBranchInput) =>
      ipcRenderer.invoke('workspaces:createWorktreeForBranch', input),
    createZoneResource: (input: import('../shared/space-addresses').SpaceZoneResourceInput) =>
      ipcRenderer.invoke('workspaces:createZoneResource', input),
    removeWorktree: (input: RemoveWorktreeInput) =>
      ipcRenderer.invoke('workspaces:removeWorktree', input),
    worktreeRemovalNotice: (workspaceId: string) =>
      ipcRenderer.invoke('workspaces:worktreeRemovalNotice', workspaceId),
    runFanOut: (input: RunFanOutInput) => ipcRenderer.invoke('workspaces:runFanOut', input),
    keepOneOfFanOut: (input: KeepOneOfFanOutInput) =>
      ipcRenderer.invoke('workspaces:keepOneOfFanOut', input)
  },
  git: {
    lines: (input: import('../shared/git-contracts').GitLinesTarget) => ipcRenderer.invoke('git:lines', input),
    review: (input: import('../shared/git-contracts').GitReviewTarget) => ipcRenderer.invoke('git:review', input),
    worktrees: (input: import('../shared/git-contracts').GitWorktreesTarget) => ipcRenderer.invoke('git:worktrees', input),
    commitDetails: (workspaceId: string, input: import('../shared/git-contracts').GitCommitDetailsInput) =>
      ipcRenderer.invoke('git:commitDetails', workspaceId, input),
    commitDiff: (workspaceId: string, descriptor: import('../shared/git-contracts').GitCommitDiffDescriptor) =>
      ipcRenderer.invoke('git:commitDiff', workspaceId, descriptor),
    projectIdentity: (workspaceId: string) => ipcRenderer.invoke('git:projectIdentity', workspaceId),
    history: (workspaceId: string, input?: GitHistoryInput) =>
      ipcRenderer.invoke('git:history', workspaceId, input),
    compareBranches: (workspaceId: string, input: GitBranchCompareInput) =>
      ipcRenderer.invoke('git:compareBranches', workspaceId, input),
    branchDiff: (workspaceId: string, descriptor: GitBranchDiffDescriptor) =>
      ipcRenderer.invoke('git:branchDiff', workspaceId, descriptor),
    status: (workspaceId: string) => ipcRenderer.invoke('git:status', workspaceId),
    stage: (workspaceId: string, path: string) => ipcRenderer.invoke('git:stage', workspaceId, path),
    commit: (workspaceId: string, message: string) =>
      ipcRenderer.invoke('git:commit', workspaceId, message),
    diff: (workspaceId: string, workspacePath: string) =>
      ipcRenderer.invoke('git:diff', workspaceId, workspacePath),
    unstage: (workspaceId: string, path: string) => ipcRenderer.invoke('git:unstage', workspaceId, path),
    prepareDiscard: (workspaceId: string, target: GitDiscardTarget) =>
      ipcRenderer.invoke('git:prepareDiscard', workspaceId, target),
    discard: (workspaceId: string, review: GitDiscardReview) =>
      ipcRenderer.invoke('git:discard', workspaceId, review),
    push: (workspaceId: string, options?: GitPushOptions) => ipcRenderer.invoke('git:push', workspaceId, options),
    pull: (workspaceId: string, options?: { strategy?: GitPullStrategy }) =>
      ipcRenderer.invoke('git:pull', workspaceId, options),
    fetch: (workspaceId: string, options?: GitRemoteOptions) => ipcRenderer.invoke('git:fetch', workspaceId, options),
    aheadBehind: (workspaceId: string) => ipcRenderer.invoke('git:aheadBehind', workspaceId)
  },
  gh: {
    prReadiness: (workspaceId: string) => ipcRenderer.invoke('gh:prReadiness', workspaceId),
    createPullRequest: (workspaceId: string, input: CreatePullRequestInput) =>
      ipcRenderer.invoke('gh:createPullRequest', workspaceId, input)
  },
  files: {
    sharePublic: params => ipcRenderer.invoke('files:sharePublic', params),
    shareUndoPublic: params => ipcRenderer.invoke('files:shareUndoPublic', params),
    inspectSharePublic: params => ipcRenderer.invoke('files:inspectSharePublic', params),
    readPublic: (params: import('@agentmux/core').FileReadParams) => ipcRenderer.invoke('files:readPublic', params),
    listPublic: (params: import('@agentmux/core/files').FileListParams) => ipcRenderer.invoke('files:listPublic', params),
    writePublic: (params: import('@agentmux/core/files').FileWriteParams) => ipcRenderer.invoke('files:writePublic', params),
    createPublic: (params: import('@agentmux/core').FileCreateParams) => ipcRenderer.invoke('files:createPublic', params),
    importPublic: params => ipcRenderer.invoke('files:importPublic', params),
    historyPublic: params => ipcRenderer.invoke('files:historyPublic', params),
    restorePublic: params => ipcRenderer.invoke('files:restorePublic', params),
    undoPublic: params => ipcRenderer.invoke('files:undoPublic', params),
    list: (workspaceId: string, path?: string, limit?: number) => ipcRenderer.invoke('files:list', workspaceId, path, limit),
    readDirectory: (workspaceId: string, path: string) =>
      ipcRenderer.invoke('files:readDirectory', workspaceId, path),
    read: (workspaceId: string, path: string, target?: import('../shared/contracts').WorkspaceSshFileTarget) =>
      ipcRenderer.invoke('files:read', workspaceId, path, target),
    readPreview: (workspaceId: string, path: string, options?: import('../shared/workspace-file-preview').WorkspaceFilePreviewReadOptions) =>
      ipcRenderer.invoke('files:readPreview', workspaceId, path, options),
    readPreviewResource: request => ipcRenderer.invoke('files:readPreviewResource', request),
    cancelPreviewResource: id => ipcRenderer.invoke('files:cancelPreviewResource', id),
    openHtmlPreview: (workspaceId: string, path: string, content: string) => ipcRenderer.invoke('files:openHtmlPreview', workspaceId, path, content),
    releaseHtmlPreview: (id: string) => ipcRenderer.invoke('files:releaseHtmlPreview', id),
    openMediaStream: (workspaceId: string, path: string) => ipcRenderer.invoke('files:openMediaStream', workspaceId, path),
    releaseMediaStream: (id: string) => ipcRenderer.invoke('files:releaseMediaStream', id),
    mediaStreamStatus: (id: string) => ipcRenderer.invoke('files:mediaStreamStatus', id),
    openBook: request => ipcRenderer.invoke('files:openBook', request).then(unwrapIpcResult<import('@agentmux/editor-extensions/book-reader/protocol').OpenedBook>),
    loadBookSection: (id, index) => ipcRenderer.invoke('files:loadBookSection', id, index).then(unwrapIpcResult<string>),
    unloadBookSection: (id, index) => ipcRenderer.invoke('files:unloadBookSection', id, index).then(unwrapIpcResult<void>),
    resolveBookHref: (id, href, fromSection) => ipcRenderer.invoke('files:resolveBookHref', id, href, fromSection).then(unwrapIpcResult<import('@agentmux/editor-extensions/books').BookLocation | null>),
    closeBook: id => ipcRenderer.invoke('files:closeBook', id).then(unwrapIpcResult<void>),
    openSource: (workspaceId: string, path: string) => ipcRenderer.invoke('files:openSource', workspaceId, path),
    readSource: (id: string, readId: string, offset: number, length: number) => ipcRenderer.invoke('files:readSource', id, readId, offset, length),
    cancelSourceRead: (id: string, readId: string) => ipcRenderer.invoke('files:cancelSourceRead', id, readId),
    releaseSource: (id: string) => ipcRenderer.invoke('files:releaseSource', id),
    comicArchiveEntries: (id: string, operationId: string) => ipcRenderer.invoke('files:comicArchiveEntries', id, operationId),
    readComicArchiveEntry: (id: string, operationId: string, path: string) => ipcRenderer.invoke('files:readComicArchiveEntry', id, operationId, path),
    renderDiagram: (request: import('@agentmux/editor-extensions/diagram').FileDiagramRequest) => ipcRenderer.invoke('files:renderDiagram', request),
    cancelDiagram: (id: string) => ipcRenderer.invoke('files:cancelDiagram', id),
    build: (workspaceId: string, request: import('../shared/file-build').FileBuildRequest) => ipcRenderer.invoke('files:build', workspaceId, request),
    inspectBuild: (id: string) => ipcRenderer.invoke('files:inspectBuild', id),
    cancelBuild: (id: string) => ipcRenderer.invoke('files:cancelBuild', id),
    releaseBuild: (id: string) => ipcRenderer.invoke('files:releaseBuild', id),
    readBookmark: (workspaceId: string, path: string) =>
      ipcRenderer.invoke('files:readBookmark', workspaceId, path),
    write: (workspaceId: string, input: WorkspaceFileWriteInput, target?: import('../shared/contracts').WorkspaceSshFileTarget) =>
      ipcRenderer.invoke('files:write', workspaceId, input, target),
    observe: (workspaceId: string, path: string, reportUnsupported?: true) => ipcRenderer.invoke('files:observe', workspaceId, path, reportUnsupported),
    unobserve: (workspaceId: string, path: string) => ipcRenderer.invoke('files:unobserve', workspaceId, path),
    onInvalidated(listener: (event: WorkspaceFileInvalidated) => void) {
      const wrapped = (_event: Electron.IpcRendererEvent, value: WorkspaceFileInvalidated): void => listener(value)
      ipcRenderer.on(WORKSPACE_FILE_INVALIDATED_CHANNEL, wrapped)
      return () => ipcRenderer.off(WORKSPACE_FILE_INVALIDATED_CHANNEL, wrapped)
    },
    openSystem: location => ipcRenderer.invoke('files:openSystem', location),
    reveal: location => ipcRenderer.invoke('files:reveal', location)
  },
  moteChat: { call: async (method, params, target) => unwrapSessionInputOperationResult(await ipcRenderer.invoke('moteChat:call', method, params, ...(target === undefined ? [] : [target]))) },
  moteConnections: { call: (method, params, target) => ipcRenderer.invoke('moteConnections:call', method, params, ...(target === undefined ? [] : [target])) },
  automation: {
    call: (method, input) => ipcRenderer.invoke('automation:call', method, input),
    workspace: (hostId, method, input, original) => ipcRenderer.invoke('automation:workspace', hostId, method, input, original)
  },
  userContext: {
    onChange: createUserContextObserver(ipcRenderer),
    saveResource: createContextSave(ipcRenderer),
    cancelSave: token => ipcRenderer.invoke('userContext:cancel', token),
    configureAccount: input => ipcRenderer.invoke('userContext:configureAccount', input),
    openDefaultFolder: () => ipcRenderer.invoke('userContext:openDefaultFolder'),
    call: (method, input) => ipcRenderer.invoke('userContext:call', method, input)
  },
  moteGroup: { call: (method, input) => ipcRenderer.invoke('moteGroup:call', method, input) },
  moteDialogue: { inspectSetup: params => ipcRenderer.invoke('moteDialogue:setup:inspect', params), advanceSetup: params => ipcRenderer.invoke('moteDialogue:setup:advance', params), read: params => ipcRenderer.invoke('moteDialogue:read', params), link: params => ipcRenderer.invoke('moteDialogue:link', params),
    submitInput: params => ipcRenderer.invoke('moteDialogue:input:submit', params),
    inspectInput: params => ipcRenderer.invoke('moteDialogue:input:inspect', params),
    ensureRecovery: params => ipcRenderer.invoke('moteDialogue:recovery:ensure', params), inspectRecovery: params => ipcRenderer.invoke('moteDialogue:recovery:inspect', params),
    handson: { open: params => ipcRenderer.invoke('moteDialogue:handson:open', params), list: params => ipcRenderer.invoke('moteDialogue:handson:list', params),
      origins: params => ipcRenderer.invoke('moteDialogue:handson:origins', params) } },
  motePreferences: {
    read: (params, target) => ipcRenderer.invoke('motePreferences:read', params, ...(target === undefined ? [] : [target])),
    save: (params, target) => ipcRenderer.invoke('motePreferences:save', params, ...(target === undefined ? [] : [target]))
  },
  moteAvatars: {
    list: () => ipcRenderer.invoke('moteAvatars:list'),
    preview: params => ipcRenderer.invoke('moteAvatars:preview', params),
    createSeries: params => ipcRenderer.invoke('moteAvatars:createSeries', params),
    revealSeries: params => ipcRenderer.invoke('moteAvatars:revealSeries', params),
    read: async params => unwrapSessionInputOperationResult(await ipcRenderer.invoke('moteAvatars:read', params)),
    save: async params => unwrapSessionInputOperationResult(await ipcRenderer.invoke('moteAvatars:save', params))
  },
  agentPromotions: {
    call: async (method, params) => unwrapSessionInputOperationResult(await ipcRenderer.invoke('agentPromotions:call', method, params))
  },
  topics: {
    call: (method, params) => ipcRenderer.invoke('topics:call', method, params)
  },
  objectAvatars: { call: async (method, input) => unwrapSessionInputOperationResult(await ipcRenderer.invoke('spaceObjects:avatar', method, input)) },
  spaceObjects: {
    appearance: (target: SpaceObjectImageTarget) => ipcRenderer.invoke('spaceObjects:appearance', target),
    previewAvatar: (target: SpaceObjectImageTarget, input: ObjectAvatarInput) => ipcRenderer.invoke('spaceObjects:previewAvatar', target, input),
    readAvatar: (target: SpaceObjectImageTarget, ref: ObjectAvatarRef) => ipcRenderer.invoke('spaceObjects:readAvatar', target, ref)
  },
  scratch: {
    setMoteArchived: (workspaceId: string, topicId: string, archived: boolean, objectKey: string, expectedVersion: string) =>
      ipcRenderer.invoke('scratch:setMoteArchived', workspaceId, topicId, archived, objectKey, expectedVersion),
    previewMoteAvatar: (workspaceId: string, topicId: string, input: MoteAvatarInput, objectKey: string) => ipcRenderer.invoke('scratch:previewMoteAvatar', workspaceId, topicId, input, objectKey),
    saveMoteAvatar: (workspaceId: string, topicId: string, input: MoteAvatarInput, objectKey: string) => ipcRenderer.invoke('scratch:saveMoteAvatar', workspaceId, topicId, input, objectKey),
    readMoteAvatar: (workspaceId: string, topicId: string, ref: MoteAvatarRef, objectKey: string) => ipcRenderer.invoke('scratch:readMoteAvatar', workspaceId, topicId, ref, objectKey),
    listTopics: (workspaceId: string) => ipcRenderer.invoke('scratch:listTopics', workspaceId),
    readTopic: (workspaceId: string, topicId: string, expectedResource?: import('@agentmux/core/mote-preferences').MotePreferencesTarget['expectedResource']) =>
      ipcRenderer.invoke('scratch:readTopic', workspaceId, topicId, expectedResource),
    ensureMote: (workspaceId: string, topicId: string, expectedResource?: import('@agentmux/core/mote-preferences').MotePreferencesTarget['expectedResource']) =>
      ipcRenderer.invoke('scratch:ensureMote', workspaceId, topicId, expectedResource),
    ensureTopic: (workspaceId: string, topicId: string) =>
      ipcRenderer.invoke('scratch:ensureTopic', workspaceId, topicId),
    renameTitle: (workspaceId: string, topicId: string, title: string) =>
      ipcRenderer.invoke('scratch:renameTitle', workspaceId, topicId, title),
    setWikiEnabled: (workspaceId: string, topicId: string, enabled: boolean) =>
      ipcRenderer.invoke('scratch:setWikiEnabled', workspaceId, topicId, enabled),
    resetWiki: (workspaceId: string, topicId: string) =>
      ipcRenderer.invoke('scratch:resetWiki', workspaceId, topicId)
  },
  goals: { execute: request => ipcRenderer.invoke('goals:execute', request),
    handoffDiscussion: input => ipcRenderer.invoke('goals:handoffDiscussion', input) },
  demands: {
    inputEpoch: input => ipcRenderer.invoke('demands:inputEpoch', input),
    delegation: (method, input) => ipcRenderer.invoke('demands:delegation', method, input),
    onObservationIssue(listener) {
      const wrapped = (_event: Electron.IpcRendererEvent, message: string) => listener(message)
      ipcRenderer.on('demands:observationIssue', wrapped)
      return () => { ipcRenderer.removeListener('demands:observationIssue', wrapped) }
    },
    onChanged(listener) {
      const wrapped = (_event: Electron.IpcRendererEvent, goalIds: string[], snapshot: boolean) => listener(goalIds, snapshot)
      ipcRenderer.on('demands:changed', wrapped)
      return () => { ipcRenderer.removeListener('demands:changed', wrapped) }
    },
    inspectDispatch: reference => ipcRenderer.invoke('demands:inspectDispatch', reference),
    reconcileDispatch: reference => ipcRenderer.invoke('demands:reconcileDispatch', reference),
    list: () => ipcRenderer.invoke('demands:list'),
    reconcilePmoCreation: (intent, hostId, agentSessionId, createOperationId) => ipcRenderer.invoke('demands:reconcilePmoCreation', intent, hostId, agentSessionId, createOperationId),
    reconcilePmoInput: (intent, session, operationId) => ipcRenderer.invoke('demands:reconcilePmoInput', intent, session, operationId)
  },
  ui: {
    ...(process.platform === 'darwin' ? { requestMacMapLocation: () => ipcRenderer.invoke('ui:requestMacMapLocation') } : {}),
    estimateLocalMapLocation: () => ipcRenderer.invoke('ui:estimateLocalMapLocation'),
    readRuntimeVersion: () => ipcRenderer.invoke('ui:readRuntimeVersion'),
    readLoadedIdentity: () => ipcRenderer.invoke('ui:readLoadedIdentity'),
    initialTheme,
    workbenchWindows: {
      ready: () => ipcRenderer.invoke('ui:workbenchWindowsReady'),
      call: (method, input) => ipcRenderer.invoke('ui:workbenchWindowsCall', method, input),
      onRequest(listener) {
        const wrapped = (_event: Electron.IpcRendererEvent, request: import('../shared/workbench-windows').WorkbenchWindowRequest) => listener(request)
        ipcRenderer.on(WORKBENCH_WINDOW_REQUEST, wrapped)
        return () => ipcRenderer.off(WORKBENCH_WINDOW_REQUEST, wrapped)
      },
      respond: response => ipcRenderer.send(WORKBENCH_WINDOW_RESPONSE, response),
      onChanged(listener) {
        const wrapped = (_event: Electron.IpcRendererEvent, snapshot: import('../shared/workbench-windows').WorkbenchWindowSnapshot) => listener(snapshot)
        ipcRenderer.on(WORKBENCH_WINDOW_CHANGED, wrapped)
        return () => ipcRenderer.off(WORKBENCH_WINDOW_CHANGED, wrapped)
      }
    },
    onNativeBrowserInput(listener, document) {
      const wrapped = (_event: Electron.IpcRendererEvent, input: import('../shared/native-overlay').NativeBrowserInput): void => {
        if (sameNativeOverlayDocument(input.document, document)) listener(input)
      }
      ipcRenderer.on(NATIVE_BROWSER_INPUT_CHANNEL, wrapped)
      return () => ipcRenderer.off(NATIVE_BROWSER_INPUT_CHANNEL, wrapped)
    },
    nativeBrowserVisibility: document => document ? ipcRenderer.invoke('ui:nativeBrowserVisibility', document) : ipcRenderer.invoke('ui:nativeBrowserVisibility'),
    onNativeBrowserVisibility(listener, document) {
      const wrapped = (_event: Electron.IpcRendererEvent, visibility: import('../shared/native-overlay').NativeBrowserVisibility): void => {
        if (sameNativeOverlayDocument(visibility.document, document)) listener(visibility)
      }
      ipcRenderer.on(NATIVE_BROWSER_VISIBILITY_CHANNEL, wrapped)
      return () => ipcRenderer.off(NATIVE_BROWSER_VISIBILITY_CHANNEL, wrapped)
    },
    publishNativeOverlays: (regions, document) => document ? ipcRenderer.invoke('ui:publishNativeOverlays', regions, document) : ipcRenderer.invoke('ui:publishNativeOverlays', regions),
    nativeOverlayFocus: document => document ? ipcRenderer.sendSync(NATIVE_OVERLAY_FOCUS_CHANNEL, document) === true : ipcRenderer.sendSync(NATIVE_OVERLAY_FOCUS_CHANNEL) === true,
    onNativeOverlayWarning(listener, document) {
      const wrapped = (_event: Electron.IpcRendererEvent, warning: import('../shared/native-overlay').NativeOverlayWarning): void => {
        if (sameNativeOverlayDocument(warning.document, document)) listener(warning.message, warning.modalId)
      }
      ipcRenderer.on(NATIVE_OVERLAY_WARNING_CHANNEL, wrapped)
      return () => ipcRenderer.off(NATIVE_OVERLAY_WARNING_CHANNEL, wrapped)
    },
    readObjectAvatarRequests: target => ipcRenderer.invoke('ui:readObjectAvatarRequests', target).then(unwrapIpcResult<import('../shared/object-avatar-request').ObjectAvatarRequestRecord[]>),
    keepObjectAvatarRequest: request => ipcRenderer.invoke('ui:keepObjectAvatarRequest', request).then(unwrapIpcResult<void>),
    retireObjectAvatarRequest: request => ipcRenderer.invoke('ui:retireObjectAvatarRequest', request).then(unwrapIpcResult<void>),
    readTerminalRegionReading: regionId => ipcRenderer.invoke('ui:readTerminalRegionReading', regionId)
      .then(unwrapIpcResult<import('../shared/workbench-user-state').TerminalRegionReadingRecord | null>),
    writeTerminalRegionReading: (regionId, value) => ipcRenderer.invoke('ui:writeTerminalRegionReading', regionId, value).then(unwrapIpcResult<void>),
    readFileViewReading: owner => ipcRenderer.invoke('ui:readFileViewReading', owner).then(unwrapIpcResult<import('../shared/workbench-user-state').FileViewReadingRecord | null>),
    writeFileViewReading: record => ipcRenderer.invoke('ui:writeFileViewReading', record).then(unwrapIpcResult<import('../shared/workbench-user-state').FileViewReadingReceipt | null>),
    surveyDeriveHistory: (profileId, change) => ipcRenderer.invoke('ui:surveyDeriveHistory', profileId, change)
      .then(unwrapIpcResult<import('../shared/survey-derive-history').SurveyDeriveRecord[]>),
    readSourceSetupDraft: () => ipcRenderer.invoke('ui:readSourceSetupDraft').then(unwrapIpcResult<import('../shared/source-setup-draft').SavedSourceSetupDraft | null>),
    writeSourceSetupDraft: (expected, value) => ipcRenderer.invoke('ui:writeSourceSetupDraft', expected, value).then(unwrapIpcResult<string | null>),
    readKnowledgeDraft: key => ipcRenderer.invoke('ui:readKnowledgeDraft', key).then(unwrapIpcResult<import('../shared/topic-knowledge-draft').SavedKnowledgeDraft | null>),
    writeKnowledgeDraft: (key, expected, value) => ipcRenderer.invoke('ui:writeKnowledgeDraft', key, expected, value).then(unwrapIpcResult<string | null>),
    readSideQuestionDraft: owner => ipcRenderer.invoke('ui:readSideQuestionDraft', owner).then(unwrapIpcResult<import('../shared/side-question-draft').SavedSideQuestionDraft | null>),
    readAttentionQuestionDraft: owner => ipcRenderer.invoke('ui:readAttentionQuestionDraft', owner).then(unwrapIpcResult<import('../shared/attention-question-draft').AttentionQuestionDraft>),
    editAttentionQuestionDraft: (owner, delta) => ipcRenderer.invoke('ui:editAttentionQuestionDraft', owner, delta).then(unwrapIpcResult<import('@agentmux/core').AgentMuxQuestionAnswer[]>),
    writeSideQuestionDraft: (owner, expected, value) => ipcRenderer.invoke('ui:writeSideQuestionDraft', owner, expected, value).then(unwrapIpcResult<string | null>),
    readWorkbenchState: async purpose => {
      if (purpose !== 'hydrate') return ipcRenderer.invoke('ui:readWorkbenchState')
      const hydration = mintObjectId()
      const original = await ipcRenderer.invoke('ui:readWorkbenchState', hydration)
      workbenchHydration = hydration
      return original
    },
    readWorkbenchInputArchive: query => ipcRenderer.invoke('ui:readWorkbenchInputArchive', query)
      .then(unwrapIpcResult<import('../shared/workbench-user-state').WorkbenchInputArchivePage>),
    readStorageRecovery: () => ipcRenderer.invoke('ui:readStorageRecovery'),
    readCliCatalog: () => ipcRenderer.invoke('ui:readCliCatalog'),
    readCliHelp: (path, full) => ipcRenderer.invoke('ui:readCliHelp', path, full),
    readMeshLocalDiagnostics: () => ipcRenderer.invoke('ui:readMeshLocalDiagnostics'),
    readLocalRuntimeRecovery: () => ipcRenderer.invoke('ui:readLocalRuntimeRecovery'),
    retryLocalRuntimeRecovery: () => ipcRenderer.invoke('ui:retryLocalRuntimeRecovery'),
    readNativeRuntimeRepair: (target, receiptOnly) => ipcRenderer.invoke('ui:readNativeRuntimeRepair', target, receiptOnly),
    requestNativeRuntimeRepair: (target, chooseReview) => ipcRenderer.invoke('ui:requestNativeRuntimeRepair', target, chooseReview),
    retireUnstartedNativeRuntimeRepair: target => ipcRenderer.invoke('ui:retireUnstartedNativeRuntimeRepair', target),
    prepareMeshIdentity: runtimeId => ipcRenderer.invoke('ui:prepareMeshIdentity', runtimeId),
    openMeshDevice: (target: import('../shared/mesh-device-link').RemoteViewTarget) => ipcRenderer.invoke('mesh:openDevice', target),
    onMeshDeviceConnected: receive => {
      const listener = (_event: Electron.IpcRendererEvent, link: string) => receive(link)
      ipcRenderer.on('mesh:deviceConnected', listener)
      return () => ipcRenderer.removeListener('mesh:deviceConnected', listener)
    },
    resolveMeshDeviceLink: (url: string) => ipcRenderer.invoke('mesh:resolveDeviceLink', url),
    createStorageBackup: owner => ipcRenderer.invoke('ui:createStorageBackup', owner),
    importWorkbenchState: value => ipcRenderer.invoke('ui:importWorkbenchState', value),
    writeWorkbenchState: async (value, discoverDraftRows) => {
      const writeRevision = ++workbenchWriteRevision
      const receipt = await ipcRenderer.invoke('ui:writeWorkbenchState', { value, writeRevision, ...(discoverDraftRows ? { discoverDraftRows } : {}) }, workbenchHydration) as import('../shared/workbench-user-state').WorkbenchUserStateWriteReceipt
      if (!receipt || receipt.writeRevision !== writeRevision) throw new Error('The original Desktop save acknowledgement answered another input. Current input is retained.')
      const { writeRevision: _admission, ...confirmed } = receipt
      return confirmed
    },
    requestStorageFlush: options => options ? ipcRenderer.invoke('ui:requestStorageFlush', options) : ipcRenderer.invoke('ui:requestStorageFlush'),
    rendererUpdateReady: (token: string) => ipcRenderer.invoke('ui:rendererUpdateReady', token),
    recordStartupFailure: input => ipcRenderer.invoke('ui:recordStartupFailure', input),
    inspectDefaultBrowser: () => ipcRenderer.invoke('ui:inspectDefaultBrowser'),
    openDefaultBrowserSettings: () => ipcRenderer.invoke('ui:openDefaultBrowserSettings'),
    hasPendingSurveyPage: () => ipcRenderer.invoke('ui:hasPendingSurveyPage'),
    spatialLinksReady: () => ipcRenderer.invoke('ui:spatialLinksReady'),
    openObjectLink: (url, source) => ipcRenderer.invoke('ui:openObjectLink', url, source),
    onEnvironmentWarning(listener) {
      const wrapped = (_event: Electron.IpcRendererEvent, warning: string | null): void => listener(warning)
      ipcRenderer.on('ui:environmentWarning', wrapped)
      return () => ipcRenderer.off('ui:environmentWarning', wrapped)
    },
    onAppIconIssue(listener) {
      const wrapped = (_event: Electron.IpcRendererEvent, issue: string | null): void => {
        if (issue === null || typeof issue === 'string') listener(issue)
      }
      ipcRenderer.on('ui:appIconIssue', wrapped)
      return () => ipcRenderer.off('ui:appIconIssue', wrapped)
    },
    onSpatialLinkIssue(listener) {
      const wrapped = (_event: Electron.IpcRendererEvent, message: string): void => { if (typeof message === 'string') listener(message) }
      ipcRenderer.on('ui:spatialLinkIssue', wrapped)
      return () => ipcRenderer.off('ui:spatialLinkIssue', wrapped)
    },
    captureScreenshot: (mode, options) => ipcRenderer.invoke('ui:captureScreenshot', mode, options),
    exportScreenshot: input => ipcRenderer.invoke('ui:exportScreenshot', input),
    pinScreenshot: input => ipcRenderer.invoke('ui:pinScreenshot', input),
    inspectScreenshotPin: operationId => ipcRenderer.invoke('ui:inspectScreenshotPin', operationId),
    screenshotShortcutStatus: () => ipcRenderer.invoke('ui:screenshotShortcutStatus'),
    onScreenshotIssue: listener => {
      const receive = (_event: Electron.IpcRendererEvent, message: string) => listener(message)
      ipcRenderer.on('ui:screenshotIssue', receive)
      return () => { ipcRenderer.removeListener('ui:screenshotIssue', receive) }
    },
    listAgentSkills: (hostId: string, agentSessionId: string) => ipcRenderer.invoke('ui:listAgentSkills', hostId, agentSessionId),
    listWorkspaceSkills: (workspaceId, selection) => ipcRenderer.invoke('ui:listWorkspaceSkills', workspaceId, selection),
    readClipboardText: () => ipcRenderer.invoke('ui:readClipboardText'),
    writeClipboardText: (text: string) => ipcRenderer.invoke('ui:writeClipboardText', text),
    writeClipboardImage: (image: BrowserPng) => ipcRenderer.invoke('ui:writeClipboardImage', image),
    openExternal: (url: string) => ipcRenderer.invoke('ui:openExternal', url),
    exportTheme: (document, window) => ipcRenderer.invoke('ui:exportTheme', document, window),
    chooseFiles: (input, document) => ipcRenderer.invoke('ui:chooseFiles', input, document),
    chooseDirectory: (input, document) => ipcRenderer.invoke('ui:chooseDirectory', input, document),
    pathForFile: (file: File) => webUtils.getPathForFile(file),
    retainInputImage: input => ipcRenderer.invoke('ui:retainInputImage', input),
    savePastedImage: (input: { bytes: Uint8Array; extension: string }) =>
      ipcRenderer.invoke('ui:savePastedImage', input),
    captureTimelineKeyframe: token => ipcRenderer.invoke('ui:captureTimelineKeyframe', token),
    readPastedImage: (path: string) => ipcRenderer.invoke('ui:readPastedImage', path),
    revealCrashLog: () => ipcRenderer.invoke('ui:revealCrashLog'),
    notifyAgentAttention: (input: AgentAttentionNotifyInput) =>
      ipcRenderer.invoke('ui:notifyAgentAttention', input),
    setAgentAttentionCount: (count: number) => ipcRenderer.invoke('ui:setAgentAttentionCount', count),
    onAgentAttentionActivate(listener: (sessionId: string) => void) {
      const wrapped = (_event: Electron.IpcRendererEvent, sessionId: string): void => listener(sessionId)
      ipcRenderer.on(AGENT_ATTENTION_ACTIVATE_CHANNEL, wrapped)
      return () => ipcRenderer.off(AGENT_ATTENTION_ACTIVATE_CHANNEL, wrapped)
    },
    getZoomFactor: () => webFrame.getZoomFactor(),
    onZoomCommand(listener: (command: ZoomCommand) => void) {
      const wrapped = (_event: Electron.IpcRendererEvent, command: ZoomCommand): void => listener(command)
      ipcRenderer.on(ZOOM_COMMAND_CHANNEL, wrapped)
      return () => ipcRenderer.off(ZOOM_COMMAND_CHANNEL, wrapped)
    },
    zoomInterface: (step, document) => ipcRenderer.invoke('ui:zoomInterface', step, document),
    onWindowResize(listener: (event: WindowResizeEvent) => void) {
      const wrapped = (_event: Electron.IpcRendererEvent, value: WindowResizeEvent): void => listener(value)
      ipcRenderer.on(WINDOW_RESIZE_EVENT_CHANNEL, wrapped)
      return () => ipcRenderer.off(WINDOW_RESIZE_EVENT_CHANNEL, wrapped)
    }
  },
  providers: {
    list: (options?: { observation: true }) => options === undefined
      ? ipcRenderer.invoke('providers:list') : ipcRenderer.invoke('providers:list', options),
    forHost: hostId => ipcRenderer.invoke('providers:forHost', hostId),
    templateCatalog: () => ipcRenderer.invoke('providers:templateCatalog'),
    probe: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('providers:probe', input)),
    listHookScopes: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('providers:listHookScopes', input)),
    inspectHookScope: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('providers:inspectHookScope', input)),
    updateHookScope: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('providers:updateHookScope', input)),
    inspectHookActivation: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('providers:inspectHookActivation', input))
  },
  executors: {
    detect: (executorId: AgentExecutorId, hostId: string) => ipcRenderer.invoke('executors:detect', executorId, hostId),
    discover: (hostId, options) => options?.refresh === undefined
      ? ipcRenderer.invoke('executors:discover', hostId)
      : ipcRenderer.invoke('executors:discover', hostId, options.refresh),
    register: (hostId: string, input: import('@agentmux/core').AgentMuxHostExecutorConfigureInput) => ipcRenderer.invoke('executors:register', hostId, input),
    unregister: async input => unwrapSessionInputOperationResult(await ipcRenderer.invoke('executors:unregister', input))
  },
  control: {
    onRequest(listener) {
      let active = true
      const wrapped = (_event: Electron.IpcRendererEvent, request: DesktopControlRequest, ticket?: string): void => {
        if (ticket === undefined) return listener(request)
        const fail = () => ipcRenderer.send(CONTROL_RESPONSE_CHANNEL, { requestId: request.requestId, ok: false,
          error: { code: 'CONTROL_UNAVAILABLE', message: 'The original page could not confirm navigation. No navigation was applied.' } })
        void ipcRenderer.invoke('control:admitPageFocus', request.requestId, ticket).then(allowed => {
          if (allowed !== true) return
          if (active) listener(request)
          else fail()
        }, fail)
      }
      ipcRenderer.on(CONTROL_REQUEST_CHANNEL, wrapped)
      return () => { active = false; ipcRenderer.off(CONTROL_REQUEST_CHANNEL, wrapped) }
    },
    onCancellation(listener) {
      const cancel = (
        _event: Electron.IpcRendererEvent,
        cancellation: DesktopControlCancellation
      ): void => {
        listener(cancellation)
      }
      ipcRenderer.on(CONTROL_CANCEL_CHANNEL, cancel)
      return () => ipcRenderer.off(CONTROL_CANCEL_CHANNEL, cancel)
    },
    respond: (response: DesktopControlResponse) => ipcRenderer.send(CONTROL_RESPONSE_CHANNEL, response)
  },
  workbenchClose: { call: (method, input) => ipcRenderer.invoke('workbenchClose:call', method, input) },
  storageRetention: {
    inspect: owner => ipcRenderer.invoke('storageRetention:inspect', owner),
    preview: (owner, input) => ipcRenderer.invoke('storageRetention:preview', owner, input),
    apply: (owner, input) => ipcRenderer.invoke('storageRetention:apply', owner, input)
  },
  workbenchRecovery: {
    inspect: () => ipcRenderer.invoke('workbenchRecovery:inspect'),
    prepare: input => ipcRenderer.invoke('workbenchRecovery:prepare', input),
    apply: input => ipcRenderer.invoke('workbenchRecovery:apply', input),
    check: input => ipcRenderer.invoke('workbenchRecovery:check', input),
    rebuild: owner => ipcRenderer.invoke('workbenchRecovery:rebuild', owner),
    signingInspect: input => ipcRenderer.invoke('workbenchRecovery:signingInspect', input),
    signingReplace: input => ipcRenderer.invoke('workbenchRecovery:signingReplace', input)
  },
  continuousProgress: {
    goals: goalId => ipcRenderer.invoke('continuousProgress:goals', goalId),
    goalAction: (goalId, loopId, action, revision, operationId, caller) => ipcRenderer.invoke('continuousProgress:goalAction', goalId, loopId, action, revision, operationId, caller),
    list: (target, operationId) => ipcRenderer.invoke('continuousProgress:list', target, operationId),
    create: input => ipcRenderer.invoke('continuousProgress:create', input),
    update: async input => {
      const result: import('../shared/continuous-progress').ProgressUpdateResult = await ipcRenderer.invoke('continuousProgress:update', input)
      if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code })
      return result.result
    },
    action: (target: ContinuousProgressTarget, loopId: string, action: 'pause' | 'resume' | 'stop' | 'check', expectedLoop: import('@agentmux/core').ContinuousProgressLoop, operationId: string) => ipcRenderer.invoke('continuousProgress:action', target, loopId, action, expectedLoop, operationId),
    pauseForInput: (control: AgentSessionControl) => ipcRenderer.invoke('sessions:inputOccupation', control),
  },
  schedule: {
    timeline: (params: import('@agentmux/core').ScheduleParamsMap['schedule.timeline']) => ipcRenderer.invoke('schedule:timeline', params),
    readResult: (params: import('@agentmux/core').ScheduleParamsMap['schedule.result.read']) => ipcRenderer.invoke('schedule:readResult', params),
    catalog: () => ipcRenderer.invoke('schedule:catalog'),
    subscribe: (params: import('@agentmux/core').ScheduleParamsMap['schedule.subscribe']) => ipcRenderer.invoke('schedule:subscribe', params),
    list: (params: import('@agentmux/core').ScheduleParamsMap['schedule.list']) => ipcRenderer.invoke('schedule:list', params),
    history: (params: import('@agentmux/core').ScheduleParamsMap['schedule.history']) => ipcRenderer.invoke('schedule:history', params),
    inspect: (params, owner) => ipcRenderer.invoke('schedule:inspect', params, owner),
    create: (params: import('@agentmux/core').ScheduleParamsMap['schedule.create']) => ipcRenderer.invoke('schedule:create', params),
    editOccurrence: (params: import('@agentmux/core').ScheduleParamsMap['schedule.occurrence.edit']) => ipcRenderer.invoke('schedule:editOccurrence', params),
    pause: (params: import('@agentmux/core').ScheduleParamsMap['schedule.pause']) => ipcRenderer.invoke('schedule:pause', params),
    resume: (params: import('@agentmux/core').ScheduleParamsMap['schedule.resume'], ownerHostId?: string) => ipcRenderer.invoke('schedule:resume', params, ownerHostId),
    cancel: (params: import('@agentmux/core').ScheduleParamsMap['schedule.cancel']) => ipcRenderer.invoke('schedule:cancel', params)
  },
  sessions: {
    readInputEpoch: hostId => ipcRenderer.invoke('sessions:readInputEpoch', hostId),
    creation: (hostId: string, agentSessionId: string) => ipcRenderer.invoke('sessions:creation', hostId, agentSessionId),
    owner: (hostId, expectedRuntimeId) => ipcRenderer.invoke('sessions:owner', hostId, expectedRuntimeId),
    takeovers: input => ipcRenderer.invoke('sessions:takeovers', input),
    takeoverDeliver: input => ipcRenderer.invoke('sessions:takeoverDeliver', input),
    takeoverDeliverInspect: input => ipcRenderer.invoke('sessions:takeoverDeliverInspect', input),
    takeoverAdvance: input => ipcRenderer.invoke('sessions:takeoverAdvance', input),
    takeoverCancel: input => ipcRenderer.invoke('sessions:takeoverCancel', input),
    takeoverCancelInspect: input => ipcRenderer.invoke('sessions:takeoverCancelInspect', input),
    continueCreation: input => ipcRenderer.invoke('sessions:continueCreation', input),
    resolveCreationSessionId: (hostId, createOperationId) => ipcRenderer.invoke('sessions:resolveCreationSessionId', hostId, createOperationId),
    snapshot: hostId => hostId === undefined ? ipcRenderer.invoke('sessions:snapshot') : ipcRenderer.invoke('sessions:snapshot', hostId),
    nameMetadata: hostId => hostId === undefined ? ipcRenderer.invoke('sessions:nameMetadata') : ipcRenderer.invoke('sessions:nameMetadata', hostId),
    syncRuntimeBindings: hostId => hostId === undefined ? ipcRenderer.invoke('sessions:syncRuntimeBindings') : ipcRenderer.invoke('sessions:syncRuntimeBindings', hostId),
    endpointWarnings: () => ipcRenderer.invoke('sessions:endpointWarnings'),
    ...createExecutionBindingApi(ipcRenderer),
    notifyInputOccupation: control => ipcRenderer.invoke('sessions:inputOccupation', control),
    nativeSessions: input => ipcRenderer.invoke('sessions:nativeSessions', input),
    nativeHistoryPage: input => ipcRenderer.invoke('sessions:nativeHistoryPage', input),
    nativeHistoryResource: input => ipcRenderer.invoke('sessions:nativeHistoryResource', input),
    launchAgent: async (input: AgentLaunchInput, goalPmo?: import('@agentmux/host/goal-pmo-origin').GoalPmoIntent) => {
      let result: import('../shared/contracts').SessionAgentLaunchResult
      try { result = await (goalPmo === undefined ? ipcRenderer.invoke('sessions:launchAgent', input) : ipcRenderer.invoke('sessions:launchAgent', input, goalPmo)) }
      catch (error) { throw unconfirmedSessionAgentLaunch(input, error) }
      return unwrapSessionAgentLaunchResult(result)
    },
    launchTerminal: (input: TerminalLaunchInput) => ipcRenderer.invoke('sessions:launchTerminal', input).then(unwrapSessionLaunchResult),
    historySource: reference => ipcRenderer.invoke('sessions:historySource', reference),
    historySources: (options?: import('../shared/contracts.js').SessionHistorySourcesRequest) => options === undefined
      ? ipcRenderer.invoke('sessions:historySources') : ipcRenderer.invoke('sessions:historySources', options),
    confirmNativeSession: (session, input) => ipcRenderer.invoke('sessions:confirmNativeSession', session, input),
    timeline: (session: import('../shared/contracts.js').SessionHistoryReference) => ipcRenderer.invoke('sessions:timeline', session),
    timelineObservations: (sources: readonly import('../shared/contracts.js').SessionHistoryReference[]) => ipcRenderer.invoke('sessions:timelineObservations', sources),
    timelineBodyDemand: input => ipcRenderer.invoke('sessions:timelineBodyDemand', input),
    dispatches: (session, options) => ipcRenderer.invoke('sessions:dispatches', session, options),
    dispatch: (session, sourceMessageId) => ipcRenderer.invoke('sessions:dispatch', session, sourceMessageId),
    listMessages: (session, options) => ipcRenderer.invoke('sessions:messages', session, options),
    readMessage: (session, messageId, notificationId) => ipcRenderer.invoke('sessions:message', session, messageId, notificationId),
    approveOutboxMessage: (session, original) => ipcRenderer.invoke('sessions:approveOutboxMessage', session, original),
    notifyMessage: (session, messageId, operationId) => ipcRenderer.invoke('sessions:notifyMessage', session, messageId, operationId),
    inspectMessageNotification: (session, messageId, operationId) => ipcRenderer.invoke('sessions:inspectMessageNotification', session, messageId, operationId),
    messageEvents: (session, options) => ipcRenderer.invoke('sessions:messageEvents', session, options),
    spawns: (session, options) => ipcRenderer.invoke('sessions:spawns', session, options),
    historyPage: (session: import('../shared/contracts.js').SessionHistoryReference, options?: AgentSessionHistoryPageOptions) =>
      ipcRenderer.invoke('sessions:historyPage', session, options),
    readHistory: async (reference, options, context) => {
      const token = mintObjectId()
      const pending = ipcRenderer.invoke('sessions:readHistory', token, reference, options)
      const release = context?.onAbort?.(() => { void ipcRenderer.invoke('sessions:cancelHistoryRead', token).catch(() => {}) })
      try { return await pending } finally { release?.() }
    },
    readUsage: async (reference, options, context) => {
      const token = mintObjectId()
      const pending = ipcRenderer.invoke('sessions:readUsage', token, reference, options)
      const release = context?.onAbort?.(() => { void ipcRenderer.invoke('sessions:cancelHistoryRead', token).catch(() => {}) })
      try { return await pending } finally { release?.() }
    },
    inspectRecord: async (reference, options, context) => {
      const token = mintObjectId()
      const pending = ipcRenderer.invoke('sessions:inspectRecord', token, reference, options)
      const release = context?.onAbort?.(() => { void ipcRenderer.invoke('sessions:cancelHistoryRead', token).catch(() => {}) })
      try { return await pending } finally { release?.() }
    },
    deleteRecord: async (reference, options, context) => {
      const token = mintObjectId()
      const pending = ipcRenderer.invoke('sessions:deleteRecord', token, reference, options)
      const release = context?.onAbort?.(() => { void ipcRenderer.invoke('sessions:cancelHistoryRead', token).catch(() => {}) })
      try { return await pending } finally { release?.() }
    },
    historyResource: (session, input) => ipcRenderer.invoke('sessions:historyResource', session, input),
    observeHistory: async (session, listener, options) => {
      const token = mintObjectId()
      let disposed = false
      let releaseAbort: (() => void) | undefined
      const receive = (_event: unknown, payload: SessionHistoryObservationEvent): void => {
        if (!disposed && payload.token === token && payload.observation.agentSessionId === session.agentSessionId) listener(payload.observation)
      }
      const dispose = (): void => {
        if (disposed) return
        disposed = true
        ipcRenderer.removeListener(SESSION_HISTORY_OBSERVATION_CHANNEL, receive)
        try { releaseAbort?.() }
        finally { void ipcRenderer.invoke('sessions:releaseHistoryObservation', token).catch(() => {}) }
      }
      ipcRenderer.on(SESSION_HISTORY_OBSERVATION_CHANNEL, receive)
      try {
        releaseAbort = options?.onAbort?.(dispose)
        if (disposed) {
          releaseAbort?.()
          throw new Error('History observation was cancelled before acquisition.')
        }
        const ready: SessionHistoryObservationReady = await ipcRenderer.invoke('sessions:observeHistory', token, session)
        if (disposed) {
          throw new Error('History observation was released before ready.')
        }
        if ('error' in ready) throw Object.assign(new Error(ready.error.message), { code: ready.error.code })
        return { source: ready.source, dispose }
      } catch (error) { dispose(); throw error }
    },
    attach: (session: SessionControl, afterSequence = 0, reading?: import('../shared/contracts').TerminalReadingRequest) =>
      ipcRenderer.invoke('sessions:attach', session, afterSequence, reading),
    refreshAttachment: (session, attachmentId, afterByte, reading) =>
      ipcRenderer.invoke('sessions:refreshAttachment', session, attachmentId, afterByte, reading),
    replay: (attachmentId, afterByte, throughByte) => ipcRenderer.invoke('sessions:replay', attachmentId, afterByte, throughByte),
    detach: (attachmentId: string) => ipcRenderer.invoke('sessions:detach', attachmentId),
    write: (session: SessionControl, data: AgentMuxRunInputData, source: AgentMuxAgentWriteInput['source'], observation?: import('@agentmux/core/control').InputObservationReference) => {
      const parent = readInputObservation(observation)
      return ipcRenderer.invoke('sessions:write', session, data, source, ...(parent ? [parent] : []))
    },
    paste: (session: SessionControl, text: string, terminalData: string, observation?: import('@agentmux/core/control').InputObservationReference) => {
      const parent = readInputObservation(observation)
      return ipcRenderer.invoke('sessions:paste', session, text, terminalData, ...(parent ? [parent] : []))
    },
    recordDeliveryFailure: record => ipcRenderer.invoke('sessions:recordDeliveryFailure', record),
    submitPrompt: (session, prompt, operationId, condition, choice, authorHuman, agentMuxNote, sourceChannel, goalContinuation, goalPmo, goalDispatch, inputContextCapture, inputImages) =>
      ipcRenderer.invoke('sessions:submitPrompt', session, prompt, operationId, condition, choice, authorHuman, agentMuxNote, sourceChannel, goalContinuation, goalPmo, goalDispatch, inputContextCapture, inputImages),
    replyQuestion: (session, input) => ipcRenderer.invoke('sessions:replyQuestion', session, input),
    inputMailbox: (session, options) => ipcRenderer.invoke('sessions:inputMailbox', session, options),
    inspectMoteInput: (session, observationId) => ipcRenderer.invoke('sessions:inspectMoteInput',session,observationId),
    inspectInput: (session, key, inspectNativeAdoption) => ipcRenderer.invoke('sessions:inspectInput', session, key, inspectNativeAdoption),
    inspectSubmission: (session, key) => ipcRenderer.invoke('sessions:inspectSubmission', session, key),
    stopInputWaiting: (session, ref, cancelOperationId) => ipcRenderer.invoke('sessions:stopInputWaiting', session, ref, cancelOperationId),
    rejoinInputWaiting: (...args) => ipcRenderer.invoke('sessions:rejoinInputWaiting', ...args),
    respondInteraction: (session, response, intent) =>
      ipcRenderer.invoke('sessions:respondInteraction', session, response, intent),
    inspectInteraction: (session, operationId) => ipcRenderer.invoke('sessions:inspectInteraction', session, operationId),
    inspectInformation: (session) => ipcRenderer.invoke('sessions:inspectInformation', session),
    inspectConfiguration: (session, operationId) => ipcRenderer.invoke('sessions:inspectConfiguration', session, operationId),
    setConfiguration: (session, request) => ipcRenderer.invoke('sessions:setConfiguration', session, request),
    setPosture: (session: AgentSessionControl, choice: import('@agentmux/core').PostureChoice, operationId: string, action: 'apply' | 'inspect') =>
      ipcRenderer.invoke('sessions:setPosture', session, choice, operationId, action),
    reconcileReopen: async (reference: import('../shared/contracts.js').SessionHistoryReference, expectedRetiredAt: number, operationId: string) =>
      unwrapSessionReopenResult(await ipcRenderer.invoke('sessions:reconcile-reopen', reference, expectedRetiredAt, operationId)),
    reopen: async (reference: import('../shared/contracts.js').SessionHistoryReference, expectedRetiredAt: number, operationId: string) =>
      unwrapSessionReopenResult(await ipcRenderer.invoke('sessions:reopen', reference, expectedRetiredAt, operationId)),
    resume: (session: AgentSessionControl, prompt: string, operationId: string, agentMuxNote?: string, inputEpoch?: string) =>
      ipcRenderer.invoke('sessions:resume', session, prompt, operationId, agentMuxNote, inputEpoch),
    restart: (session: AgentSessionControl, operationId: string, observeOnly?: boolean) =>
      withStopTimeout(ipcRenderer.invoke('sessions:restart', session, operationId, observeOnly), undefined, sessionRestartTimeoutError)
        .catch(error => sessionObservationResult(() => Promise.reject(error))),
    interrupt: (session: SessionControl) => ipcRenderer.invoke('sessions:interrupt', session),
    resize: (attachmentId: string, cols: number, rows: number) =>
      ipcRenderer.invoke('sessions:resize', attachmentId, cols, rows),
    observeStorage: (session: SessionControl) => ipcRenderer.invoke('sessions:observeStorage', session),
    controlContinuity: (hostId: string, input: import('@agentmux/core/agent-session-recovery').AgentMuxContinuityControlInput) => ipcRenderer.invoke('sessions:controlContinuity', hostId, input),
    refresh: (session: SessionControl) => ipcRenderer.invoke('sessions:refresh', session),
    recover: (session: SessionControl, workspacePath?: string, operationId?: string, request?: Pick<import('@agentmux/core/agent-session-recovery').AgentMuxAgentContinuityInput, 'trigger' | 'timingOverride' | 'input' | 'inputEpoch'>) =>
      ipcRenderer.invoke('sessions:recover', session, workspacePath, operationId, request),
    // 唯一带超时的那条：等 Runtime 收尾必须有上限，否则一次没回执的握手会把关闭按钮永久锁死。
    // 理由与取值见 shared/session-stop-timeout.ts。
    stop: (session: SessionControl, operationId?: string) => withStopTimeout(ipcRenderer.invoke('sessions:stop', session, operationId)),
    inspectStop: (session: AgentSessionControl, operationId: string) => ipcRenderer.invoke('sessions:inspectStop', session, operationId),
    onEvent(listener: (event: RuntimeEvent) => void) {
      const wrapped = (_event: Electron.IpcRendererEvent, value: RuntimeEvent): void => listener(value)
      ipcRenderer.on(SESSION_EVENT_CHANNEL, wrapped)
      return () => ipcRenderer.off(SESSION_EVENT_CHANNEL, wrapped)
    },
    setTerminalEventDemand: (hostId, runId, active) => ipcRenderer.invoke('sessions:setTerminalEventDemand', hostId, runId, active)
  },
  toolkit: {
    list: async () => (await ipcRenderer.invoke('toolkit:list')).tools,
    get: async (toolId, executionId) => (await ipcRenderer.invoke('toolkit:get', toolId, executionId)).snapshot,
    script: async (toolId) => (await ipcRenderer.invoke('toolkit:script', toolId)).script,
    run: async (toolId, input) => (await ipcRenderer.invoke('toolkit:run', toolId, input)).snapshot,
    evaluate: async (toolId, input) => (await ipcRenderer.invoke('toolkit:evaluate', toolId, input)).snapshot,
    action: async (toolId, actionId, input) => (await ipcRenderer.invoke('toolkit:action', toolId, actionId, input)).snapshot,
    stop: async (toolId, executionId, options) => (await ipcRenderer.invoke('toolkit:stop', toolId, executionId, options)).snapshot,
    add: async (toolId, value) => ipcRenderer.invoke('toolkit:add', toolId, value),
    update: async (toolId, changes, expected) => ipcRenderer.invoke('toolkit:update', toolId, changes, expected),
    remove: async (toolId, expected) => ipcRenderer.invoke('toolkit:remove', toolId, expected),
    observe(toolId, onSnapshot, onEnd, options) {
      const id = mintObjectId()
      let closed = false
      const snapshot = (_event: Electron.IpcRendererEvent, value: any) => {
        if (!closed && value.id === id) onSnapshot(value.snapshot)
      }
      const end = (_event: Electron.IpcRendererEvent, value: any) => { if (!closed && value.id === id) { dispose(); onEnd?.(value.reason) } }
      const dispose = () => {
        if (closed) return
        closed = true
        ipcRenderer.off(TOOLKIT_CHANGED_CHANNEL, snapshot); ipcRenderer.off(TOOLKIT_ENDED_CHANNEL, end)
        void ipcRenderer.invoke('toolkit:release', id).catch(() => {})
      }
      ipcRenderer.on(TOOLKIT_CHANGED_CHANNEL, snapshot); ipcRenderer.on(TOOLKIT_ENDED_CHANNEL, end)
      void ipcRenderer.invoke('toolkit:observe', toolId, id, options).catch(error => {
        if (!closed) { dispose(); onEnd?.(String(error instanceof Error ? error.message : error)) }
      })
      return { dispose }
    }
  },
  browser: {
    historyPersistence: retry => ipcRenderer.invoke('browser:historyPersistence', retry),
    onHistoryPersistence(listener) {
      const receive = (_event: Electron.IpcRendererEvent, status: Parameters<typeof listener>[0]) => listener(status)
      ipcRenderer.on('browser:historyPersistenceChanged', receive)
      return () => ipcRenderer.off('browser:historyPersistenceChanged', receive)
    },
    onPageMenu(listener: (event: BrowserPageMenuEvent) => void) {
      const wrapped = (_event: Electron.IpcRendererEvent, value: BrowserPageMenuEvent): void => listener(value)
      ipcRenderer.on(BROWSER_PAGE_MENU_CHANNEL, wrapped)
      return () => ipcRenderer.off(BROWSER_PAGE_MENU_CHANNEL, wrapped)
    },
    choosePageMenu: (id, choice) => ipcRenderer.invoke('browser:choosePageMenu', id, choice),
    getRecoveryPreview: id => ipcRenderer.invoke('browser:getRecoveryPreview', id),
    getLastSeenFavicons: ids => ipcRenderer.invoke('browser:getLastSeenFavicons', ids),
    captureInputContext: browserId => ipcRenderer.invoke('browser:captureInputContext', browserId),
    captureInputFrame: browserId => ipcRenderer.invoke('browser:captureInputFrame', browserId),
    prepareInputSelection: input => ipcRenderer.invoke('browser:prepareInputSelection', input),
    readInputSelection: operationId => ipcRenderer.invoke('browser:readInputSelection', operationId),
    readSelectionImage: reference => ipcRenderer.invoke('browser:readSelectionImage', reference),
    freezeInputContext: input => ipcRenderer.invoke('browser:freezeInputContext', input),
    listRetainedUploads: () => ipcRenderer.invoke('browser:listRetainedUploads'),
    discardRetainedUpload: (selectionId, document) => ipcRenderer.invoke('browser:discardRetainedUpload', selectionId, document),
    inspectResource: id => ipcRenderer.invoke('browser:inspectResource', id),
    restoreResource: (id, admittedControlRequestId) => ipcRenderer.invoke('browser:restoreResource', id, admittedControlRequestId),
    listTargets: workspaceId => ipcRenderer.invoke('browser:listTargets', workspaceId),
    createExternalPairing: workspaceId => ipcRenderer.invoke('browser:createExternalPairing', workspaceId),
    revealExternalExtension: () => ipcRenderer.invoke('browser:revealExternalExtension'),
    stopSharingExternal: id => ipcRenderer.invoke('browser:stopSharingExternal', id),
    onTargetsChanged(listener) {
      const wrapped = (): void => listener()
      ipcRenderer.on('browser:targetsChanged', wrapped)
      return () => ipcRenderer.off('browser:targetsChanged', wrapped)
    },
    forgetAppLinkScheme: (scheme, expected) => ipcRenderer.invoke('browser:forgetAppLinkScheme', scheme, expected),
    create: (id: string, url: string, workspaceId: string | null, rememberedProfileId?: string, mode?: import('@agentmux/core').AgentMuxBrowserMode, viewport?: BrowserViewport, capsuleId?: string, capsuleOpenOperationId?: string) => ipcRenderer.invoke('browser:create', id, url, workspaceId, rememberedProfileId, mode, viewport, capsuleId, capsuleOpenOperationId),
    navigate: (id: string, url: string) => ipcRenderer.invoke('browser:navigate', id, url),
    back: (id: string) => ipcRenderer.invoke('browser:back', id),
    forward: (id: string) => ipcRenderer.invoke('browser:forward', id),
    reload: (id: string) => ipcRenderer.invoke('browser:reload', id),
    stopLoading: (id: string, navigationId: string) => ipcRenderer.invoke('browser:stopLoading', id, navigationId),
    zoom: (id, step) => ipcRenderer.invoke('browser:zoom', id, step),
    readPageSummary: (id, navigationId, url) => ipcRenderer.invoke('browser:readPageSummary', id, navigationId, url),
    findInPage: (id, text, request) => ipcRenderer.invoke('browser:findInPage', id, text, request),
    stopFindInPage: (id, request) => ipcRenderer.invoke('browser:stopFindInPage', id, request),
    switchProfile: (id: string, profileId: string) => ipcRenderer.invoke('browser:switchProfile', id, profileId),
    listProfiles: () => ipcRenderer.invoke('browser:listProfiles'),
    readProfiles: () => ipcRenderer.invoke('browser:readProfiles'),
    prepareProfileCookieImport: (id, operationId, source, scope) => ipcRenderer.invoke('browser:prepareProfileCookieImport', id, operationId, source, scope),
    importProfileCookies: (id, reviewId) => ipcRenderer.invoke('browser:importProfileCookies', id, reviewId),
    exportProfileCookies: (id, operationId, destination, scope) => ipcRenderer.invoke('browser:exportProfileCookies', id, operationId, destination, scope),
    inspectProfileCookieFiles: (id, operationId, offset, limit) => ipcRenderer.invoke('browser:inspectProfileCookieFiles', id, operationId, offset, limit),
    discardProfileCookieImport: (id, reviewId) => ipcRenderer.invoke('browser:discardProfileCookieImport', id, reviewId),
    revealProfileCookieFile: (id, operationId) => ipcRenderer.invoke('browser:revealProfileCookieFile', id, operationId),
    listProfileBookmarks: (id, folderId, operationId) => ipcRenderer.invoke('browser:listProfileBookmarks', id, folderId, operationId),
    editProfileBookmark: (id, revision, operationId, change) => ipcRenderer.invoke('browser:editProfileBookmark', id, revision, operationId, change),
    importProfileBookmarks: (id, folderId, revision, operationId, sourcePath) => ipcRenderer.invoke('browser:importProfileBookmarks', id, folderId, revision, operationId, sourcePath),
    exportProfileBookmarks: (id, folderId, revision, operationId, destinationPath) => ipcRenderer.invoke('browser:exportProfileBookmarks', id, folderId, revision, operationId, destinationPath),
    openProfileBookmark: (id, bookmarkId, browserId, revision, operationId) => ipcRenderer.invoke('browser:openProfileBookmark', id, bookmarkId, browserId, revision, operationId),
    listProfileExtensions: (id, operationId) => ipcRenderer.invoke('browser:listProfileExtensions', id, operationId),
    checkProfileExtensionUpdate: (id, extensionId) => ipcRenderer.invoke('browser:checkProfileExtensionUpdate', id, extensionId),
    prepareProfileExtension: (id, revision, operationId, source, extensionId) => ipcRenderer.invoke('browser:prepareProfileExtension', id, revision, operationId, source, extensionId),
    discardProfileExtensionReview: (id, reviewId) => ipcRenderer.invoke('browser:discardProfileExtensionReview', id, reviewId),
    applyProfileExtension: (id, revision, reviewId) => ipcRenderer.invoke('browser:applyProfileExtension', id, revision, reviewId),
    removeProfileExtension: (id, revision, extensionId, operationId) => ipcRenderer.invoke('browser:removeProfileExtension', id, revision, extensionId, operationId),
    loadProfileExtension: (id, extensionId) => ipcRenderer.invoke('browser:loadProfileExtension', id, extensionId),
    confirmProfileCreation: input => ipcRenderer.invoke('browser:confirmProfileCreation', input),
    createProfileIdentity: input => ipcRenderer.invoke('browser:createProfileIdentity', input),
    inspectProfileCreation: operationId => ipcRenderer.invoke('browser:inspectProfileCreation', operationId),
    saveProxy: (edit, proxyId, expectedRevision) => ipcRenderer.invoke('browser:saveProxy', edit, proxyId, expectedRevision),
    deleteProxy: (proxyId, expectedRevision) => ipcRenderer.invoke('browser:deleteProxy', proxyId, expectedRevision),
    assignProxy: (proxyId, expectedRevision, items) => ipcRenderer.invoke('browser:assignProxy', proxyId, expectedRevision, items),
    readProfileTrash: () => ipcRenderer.invoke('browser:readProfileTrash'),
    restoreProfile: (archiveId, expectedRevision, folderId) => ipcRenderer.invoke('browser:restoreProfile', archiveId, expectedRevision, folderId),
    setProfileTrashRetention: (archiveId, expectedRevision, purgeId, deleteAfter) => ipcRenderer.invoke('browser:setProfileTrashRetention', archiveId, expectedRevision, purgeId, deleteAfter),
    purgeProfile: (archiveId, expectedRevision, purgeId) => ipcRenderer.invoke('browser:purgeProfile', archiveId, expectedRevision, purgeId),
    inspectProfilePurge: purgeId => ipcRenderer.invoke('browser:inspectProfilePurge', purgeId),
    onProfilesChanged(listener) {
      const wrapped = (_event: unknown, list: Parameters<typeof listener>[0]): void => listener(list)
      ipcRenderer.on('browser:profilesChanged', wrapped)
      return () => ipcRenderer.off('browser:profilesChanged', wrapped)
    },
    updateProfile: (profileId: string, edit: BrowserProfileEdit, expectedRevision: string) => ipcRenderer.invoke('browser:updateProfile', profileId, edit, expectedRevision),
    setDefaultProfile: (profileId: string) => ipcRenderer.invoke('browser:setDefaultProfile', profileId),
    saveProfileView: (label, query, expectedRevision, viewId) => ipcRenderer.invoke('browser:saveProfileView', label, query, expectedRevision, viewId),
    deleteProfileView: (viewId, expectedRevision) => ipcRenderer.invoke('browser:deleteProfileView', viewId, expectedRevision),
    bulkUpdateProfiles: (items, action) => ipcRenderer.invoke('browser:bulkUpdateProfiles', items, action),
    renameProfileFolder: (folderId: string, label: string, expectedRevision: number) => ipcRenderer.invoke('browser:renameProfileFolder', folderId, label, expectedRevision),
    deleteProfileFolder: (folderId: string, expectedRevision: number) => ipcRenderer.invoke('browser:deleteProfileFolder', folderId, expectedRevision),
    deleteProfile: (profileId: string, approval: BrowserProfileDeleteApproval, expectedRevision: string) => ipcRenderer.invoke('browser:deleteProfile', profileId, approval, expectedRevision),
    inspectProfileStorage: (profileId, operationId) => ipcRenderer.invoke('browser:inspectProfileStorage', profileId, operationId),
    clearProfileStorage: input => ipcRenderer.invoke('browser:clearProfileStorage', input),
    listProfileSites: (profileId: string) => ipcRenderer.invoke('browser:listProfileSites', profileId),
    clearProfileSite: (profileId: string, site: string, approval: BrowserProfileClearSiteApproval) => ipcRenderer.invoke('browser:clearProfileSite', profileId, site, approval),
    checkProfileExit: (profileId: string) => ipcRenderer.invoke('browser:checkProfileExit', profileId),
    probeProfileNetwork: (profileId: string, operationId: string) => ipcRenderer.invoke('browser:probeProfileNetwork', profileId, operationId),
    profileNetworkHistory: (profileId: string, operationId?: string, before?: string) => ipcRenderer.invoke('browser:profileNetworkHistory', profileId, operationId, before),
    readProfileProxySignIn: (profileId: string) => ipcRenderer.invoke('browser:readProfileProxySignIn', profileId),
    setProfileProxySignIn: (profileId: string, signIn: { username: string; password: string } | null) => ipcRenderer.invoke('browser:setProfileProxySignIn', profileId, signIn),
    detectProfileImportSources: () => ipcRenderer.invoke('browser:detectProfileImportSources'),
    importProfile: (sourceToken: string, label: string) =>
      ipcRenderer.invoke('browser:importProfile', sourceToken, label),
    listInputHistory: (target: BrowserInputHistoryTarget, detail?: 'saved') => ipcRenderer.invoke('browser:listInputHistory', target, detail),
    recordInputHistory: (target: BrowserInputHistoryTarget, text: string) => ipcRenderer.invoke('browser:recordInputHistory', target, text),
    removeInputHistory: (target: BrowserInputHistoryTarget, scope: BrowserInputHistoryScope, text: string) => ipcRenderer.invoke('browser:removeInputHistory', target, scope, text),
    clearInputHistory: (target: BrowserInputHistoryTarget, scope: BrowserInputHistoryScope) => ipcRenderer.invoke('browser:clearInputHistory', target, scope),
    trafficTargets: () => ipcRenderer.invoke('browser:trafficTargets'),
    onTrafficChanged: listener => {
      const notify = () => listener()
      ipcRenderer.on(BROWSER_TRAFFIC_CHANGED_CHANNEL, notify)
      return () => ipcRenderer.off(BROWSER_TRAFFIC_CHANGED_CHANNEL, notify)
    },
    inspectTraffic: page => ipcRenderer.invoke('browser:inspectTraffic', page),
    startTraffic: browserIds => ipcRenderer.invoke('browser:startTraffic', browserIds),
    stopTraffic: id => ipcRenderer.invoke('browser:stopTraffic', id),
    exportTraffic: id => ipcRenderer.invoke('browser:exportTraffic', id),
    openDevTools: (id: string) => ipcRenderer.invoke('browser:openDevTools', id),
    setViewport: (id: string, viewport: BrowserViewport) => ipcRenderer.invoke('browser:setViewport', id, viewport),
    captureScreenshot: (id: string) => ipcRenderer.invoke('browser:captureScreenshot', id),
    startDemonstration: (id: string) => ipcRenderer.invoke('browser:startDemonstration', id),
    stopDemonstration: (id: string) => ipcRenderer.invoke('browser:stopDemonstration', id),
    listDemonstrations: () => ipcRenderer.invoke('browser:listDemonstrations'),
    inspectDemonstration: ref => ipcRenderer.invoke('browser:inspectDemonstration', ref),
    discardDemonstration: ref => ipcRenderer.invoke('browser:discardDemonstration', ref),
    getDemonstration: (id: string) => ipcRenderer.invoke('browser:getDemonstration', id),
    getTaskAssets: (id: string) => ipcRenderer.invoke('browser:getTaskAssets', id),
    prepareAgentWorkspace: input => ipcRenderer.invoke('browser:prepareAgentWorkspace', input),
    controlTask: request => ipcRenderer.invoke('browser:controlTask', request),
    importTaskAsset: (id, input) => ipcRenderer.invoke('browser:importTaskAsset', id, input),
    inspectTaskAssetCreation: (id, input) => ipcRenderer.invoke('browser:inspectTaskAssetCreation', id, input),
    saveTaskAssetDraft: (id: string, assetId: string, revision: number, content: BrowserTaskContent) => ipcRenderer.invoke('browser:saveTaskAssetDraft', id, assetId, revision, content),
    saveTaskAssetVersion: (id: string, assetId: string, revision: number, content: BrowserTaskContent) => ipcRenderer.invoke('browser:saveTaskAssetVersion', id, assetId, revision, content),
    locateTaskAssetStep: (id: string, assetId: string, revision: number, stepId: string) => ipcRenderer.invoke('browser:locateTaskAssetStep', id, assetId, revision, stepId),
    runTaskBatch: (input: BrowserTaskBatchInput) => ipcRenderer.invoke('browser:runTaskBatch', input),
    stopTaskBatch: (id: string, batchId: string) => ipcRenderer.invoke('browser:stopTaskBatch', id, batchId),
    runTaskParallel: (browserId, assetId, version, input) => ipcRenderer.invoke('browser:runTaskParallel', browserId, assetId, version, input),
    stopTaskParallel: (browserId, operationId) => ipcRenderer.invoke('browser:stopTaskParallel', browserId, operationId),
    continueTaskParallelTarget: (browserId, operationId, targetId, input) => ipcRenderer.invoke('browser:continueTaskParallelTarget', browserId, operationId, targetId, input),
    inspectTaskParallel: (browserId, options) => ipcRenderer.invoke('browser:inspectTaskParallel', browserId, options),
    listTaskParallel: (browserId, options) => ipcRenderer.invoke('browser:listTaskParallel', browserId, options),
    runTaskAsset: (input: BrowserTaskAssetRunInput) => ipcRenderer.invoke('browser:runTaskAsset', input),
    stopTaskAsset: (id: string, runId: string) => ipcRenderer.invoke('browser:stopTaskAsset', id, runId),
    runScript: (id, code, operator, operationId, caller) => ipcRenderer.invoke('browser:runScript', id, code, operator, operationId, caller),
    setOperatorAvatar: input => ipcRenderer.invoke('browser:setOperatorAvatar', input),
    checkOutcomeFields: (id, input) => ipcRenderer.invoke('browser:checkOutcomeFields', id, input),
    verifyOutcome: (id, operationId) => ipcRenderer.invoke('browser:verifyOutcome', id, operationId),
    listOperationHistory: browserId => ipcRenderer.invoke('browser:listOperationHistory', browserId) as Promise<BrowserOperation[]>,
    getOperation: (operationId: string) => ipcRenderer.invoke('browser:getOperation', operationId) as Promise<BrowserOperation | null>,
    getStepEvidence: (operationId: string, sequence: number) => ipcRenderer.invoke('browser:getStepEvidence', operationId, sequence) as Promise<BrowserStepEvidenceRead>,
    readStepResult: (operationId: string, sequence: number, options?: BrowserResultReadOptions) => ipcRenderer.invoke('browser:readStepResult', operationId, sequence, options) as Promise<BrowserResultArtifactChunk>,
    stopOperationById: (operationId: string) => ipcRenderer.invoke('browser:stopOperationById', operationId) as Promise<BrowserOperation | null>,
    replayPlan: (operationId: string) => ipcRenderer.invoke('browser:replayPlan', operationId) as Promise<BrowserReplayPlan | null>,
    runReplay: (id, plan, operator, caller) => ipcRenderer.invoke('browser:runReplay', id, plan, operator, caller),
    takeControl: (id: string) => ipcRenderer.invoke('browser:takeControl', id),
    returnControl: (id, input) => ipcRenderer.invoke('browser:returnControl', id, input),
    selectElement: (id: string) => ipcRenderer.invoke('browser:selectElement', id),
    answerAppLink: (id: string, requestId: string, allow: boolean, remember: boolean) =>
      ipcRenderer.invoke('browser:answerAppLink', id, requestId, allow, remember),
    answerSitePermission: (id, input) => ipcRenderer.invoke('browser:answerSitePermission', id, input),
    forgetSitePermission: (id, input) => ipcRenderer.invoke('browser:forgetSitePermission', id, input),
    retrySitePermissions: id => ipcRenderer.invoke('browser:retrySitePermissions', id),
    answerCertificate: (id, input) => ipcRenderer.invoke('browser:answerCertificate', id, input),
    cancelElementSelection: (id: string) => ipcRenderer.invoke('browser:cancelElementSelection', id),
    setAnnotationMarkers: (id, navigationId, markers) =>
      ipcRenderer.invoke('browser:setAnnotationMarkers', id, navigationId, markers),
    registerPresentation: (input: BrowserPresentationRegistration) =>
      ipcRenderer.invoke('browser:registerPresentation', input),
    updatePresentation: (leaseId: string, geometry: BrowserPresentationGeometry) =>
      ipcRenderer.invoke('browser:updatePresentation', leaseId, geometry),
    removePresentation: (leaseId: string) => ipcRenderer.invoke('browser:removePresentation', leaseId),
    armPresentationCapture: (leaseId: string) => ipcRenderer.invoke('browser:armPresentationCapture', leaseId),
    ackPresentationCapture: (captureId: string, ack: BrowserPresentationCaptureAck) =>
      ipcRenderer.invoke('browser:ackPresentationCapture', captureId, ack),
    activatePresentation: (leaseId: string, activation: BrowserPresentationActivation) => ipcRenderer.invoke('browser:activatePresentation', leaseId, activation),
    onPresentationEvent(listener: (event: BrowserPresentationEvent) => void) {
      const wrapped = (_event: Electron.IpcRendererEvent, value: BrowserPresentationEvent): void => listener(value)
      ipcRenderer.on(BROWSER_PRESENTATION_EVENT_CHANNEL, wrapped)
      return () => ipcRenderer.off(BROWSER_PRESENTATION_EVENT_CHANNEL, wrapped)
    },
    onPageKey(listener: (event: BrowserPageKeyEvent) => void) {
      const wrapped = (_event: Electron.IpcRendererEvent, value: BrowserPageKeyEvent): void => listener(value)
      ipcRenderer.on(BROWSER_PAGE_KEY_CHANNEL, wrapped)
      return () => ipcRenderer.off(BROWSER_PAGE_KEY_CHANNEL, wrapped)
    },
    release: (id: string, navigationId: string) => ipcRenderer.invoke('browser:release', id, navigationId),
    restore: (id: string, input: BrowserRestoreInput) =>
      ipcRenderer.invoke('browser:restore', id, input),
    close: (id: string) => ipcRenderer.invoke('browser:close', id),
    onEvent(listener: (event: BrowserEvent) => void) {
      const wrapped = (_event: Electron.IpcRendererEvent, value: BrowserEvent): void => listener(value)
      ipcRenderer.on(BROWSER_EVENT_CHANNEL, wrapped)
      return () => ipcRenderer.off(BROWSER_EVENT_CHANNEL, wrapped)
    }
  }
}

contextBridge.exposeInMainWorld('agentmux', api)
import type { MoteAvatarInput, MoteAvatarRef } from '../shared/mote-avatars.js'

import type { SpaceObjectImageTarget, ObjectAvatarInput, ObjectAvatarRef } from '@agentmux/host/object-avatars'

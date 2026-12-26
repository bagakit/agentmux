import { createTimelineKeyframeCapture } from './timeline-keyframe.js'
import { CaptureSequenceOwner } from './capture-sequence.js'
import { MountedTerminalOwner, parseAgentProgressParams, parseMoteDirectParams, parseSpaceLinkParams, parseSpaceLinkResult } from '@agentmux/core'
import { registerAgentTakeoverIpc } from './agent-takeover-ipc.js'
import { registerMeshNetworkIpc } from './mesh-network-ipc.js'
import type { localMeshIdentity } from './local-identity-setup.js'
import { localDiagnosticFailure } from '@agentmux/core'
import { readMeshLocalDiagnostics } from './mesh-local-diagnostics.js'
import { desktopAgentSessionStorePath } from './agent-session-store-path.js'
import { openRemoteViewForDevices, resolvePinnedMeshDeviceLink } from './mesh-device-window.js'
import { registerSourceFilesIpc } from './source-files-ipc.js'
import { SpaceObjectAvatarOwner } from './space-object-avatar.js'
import { createSpaceObjectAvatarResolver } from './space-object-avatar-target.js'
import { isObjectAvatarMethod } from '@agentmux/core/object-avatar'
import { createDesktopWorkbenchClosePorts, WorkbenchCloseOwner } from './workbench-close-owner.js'
import { DesktopStorageRecoveryExports } from './storage-recovery-exports.js'
import { createWorkbenchRecoveryApi } from './workbench-recovery.js'
import { parseSpaceCloseParams, spaceCloseDigest, SPACE_CLOSE_METHODS, type SpaceCloseMethod, type SpaceCloseContext } from '@agentmux/core'
import { configureChannelHeader, configureGoalsCommonActions, executeSettingsPreferencesControl } from './settings-preferences-control.js'
import { isSettingsPreferenceMethod } from '@agentmux/core'
import { SettingsTailcatConfiguration } from './settings-tailcat-configuration.js'
import { notesStorageInspection } from '@agentmux/core'
import { registerSpaceMountIpc } from './space-mount-ipc.js'
import { registerBrowserTrafficIpc } from './browser-traffic-ipc.js'
import { registerBrowserTaskParallelIpc } from './browser-task-parallel-ipc.js'
import { createProfileCookieFileIo } from './browser-profile-cookie-file-io.js'
import { confirmProfileStorage } from './browser-profile-storage-confirmation.js'
import { confirmProfileCookieFile } from './browser-profile-cookie-file-confirmation.js'
import { parseBrowserTaskControlPayload } from '@agentmux/core/control'
import { createBrowserProfileBookmarkOpener } from './browser-profile-bookmark-open.js'
import { desktopRpcMethods } from './desktop-rpc-exposure.js'
import { AppCaptureSource } from './app-capture.js'
import { WorkspaceFileSources } from './workspace-file-sources.js'
import { WorkspaceCbrArchives } from './workspace-cbr-archives.js'
import { AppRecordingOwner } from './app-recording.js'
import { observeHumanContextPageDefaults } from './settings/modules/human-context.js'
import { confirmAppPageGrant, confirmPageDefault } from './app-page-approval.js'
import { createAppCapturePort } from './app-capture-owner.js'
import { isTerminalMouseReportPayload } from '@agentmux/core'
import { bindAppBrandIcon } from './app-brand-icon.js'
import { registerExecutionBindingIpc } from './execution-binding-ipc.js'
import { createDesktopExecutionBindings } from './desktop-execution-bindings'
import { preparePublicUserProfile } from '@agentmux/host/author-profile'
import { fileUploadRevision, parseFileListParams, parseFileListResult, parseFileUploadIdentity, parseFileUploadResult } from '@agentmux/core/files'
import { attachLauncherAgentPosition, captureGoalDiscussionLauncherLaunch, confirmGoalDiscussionLauncherLaunch, handoffGoalDiscussion, launcherCreationSpatialIntent } from './goal-discussion-handoff.js'
import { desktopGoalControl, desktopGoalChanges, observeDesktopGoalChanges, readDesktopGoals, confirmDesktopGoalParticipation, reconcileDesktopGoalDispatch } from './desktop-goals.js'
import { hostGoalRecord } from '@agentmux/host/goal-projection'
import { sessionRecoveryOperationResult } from './session-recovery-operation'
import { registerMoteChatIpc } from './mote-chat-ipc.js'
import { callCapsuleFromApp } from './capsule-ipc.js'
import { createRemoteCapsulePresentation } from './remote-capsule-presentation.js'
import { capsulePageChrome } from './capsule-page-chrome.js'
import { capsulePresentation, resolveCapsuleColdDocument, createCapsuleBrowserDocument } from './capsule-presentation.js'
import { openDesktopObjectLink } from './desktop-object-link.js'
import { capsuleDocumentIpc } from './capsule-document-ipc.js'
import { CapsuleReplyAuthority } from './capsule-reply-authority.js'
import { AgentLearningAuthority } from './agent-learning-authority.js'
import { registerAgentLearningIpc } from './agent-learning-ipc.js'
import type { CapsulePort } from '@agentmux/core/capsule'
import { mintObjectId } from '@agentmux/core/object-id'
import { ClientIncidentIpcOwner } from './client-incident-ipc.js'
import { ClientIncidentRuntimeOwner } from './client-incident-runtime.js'
import type { ClientIncidentArchive } from '@agentmux/host/client-incident-archive'
import { isAgentSchedule } from '@agentmux/core'
import { parseFileShareUndoParams, parseFileShareUndoResult } from '@agentmux/core/files'
import { NoteSharedUndoOwner } from '@agentmux/host/note-shared-undo-owner'
import { NoteSharedFileDeleteOwner } from '@agentmux/host/note-shared-file-delete-owner'
import { NoteSharedBlockOwner } from '@agentmux/host/note-shared-block-owner'
import { parseFileShareParams, parseFileShareResult, parseFileShareInspectParams, parseFileShareInspectResult } from '@agentmux/core/files'
import { RendererAllocationSampler } from './renderer-allocations.js'
import type { PerformanceSceneOwner } from './performance-scene.js'
import type { RendererHeapSnapshotOwner } from './renderer-heap-snapshot.js'
import { registerHeapSnapshotFileIpc } from './renderer-heap-snapshot-ipc.js'
import { isApplicationAccessMethod, parseApplicationAccessParams, type AgentMuxApplicationAccessOwner } from '@agentmux/core'
import { registerConversationReadIpc } from './conversation-read-ipc'
import { registerBrowserResourceIpc } from './browser-resource-ipc.js'
import { browserAgentAuthority, releaseBrowserAgentsOnRetirement } from './browser-agent-authority.js'
import { createBrowserInputContextPorts, registerBrowserInputContextIpc } from './browser-input-context-ipc.js'
import { readBrowserProfileSnapshot, registerBrowserProfileEditorIpc } from './browser-profile-editor-ipc.js'
import { RendererV8Profiler } from './renderer-v8-profile.js'
import { RendererCacheController } from './renderer-cache.js'
import { RendererMemoryInspector } from './renderer-memory.js'
import { RendererAnimationInspector } from './renderer-animations.js'
import { registerPerformanceCaptureIpc } from './performance-capture-ipc.js'
import { RendererTimelineTracer } from './renderer-trace.js'
import { ConversationLandmarkStore } from '@agentmux/core'
import { registerMoteConnectionIpc } from './mote-connection-ipc.js'
import { NativeOverlayWindows } from './native-overlay-windows.js'
import type { WorkbenchWindows } from './workbench-windows.js'
import { WORKBENCH_WINDOW_RESPONSE } from '../shared/workbench-windows.js'
import { goalRoleInputNote } from '@agentmux/host/goal-role-input'
import { registerConnectorIpc } from './connector-ipc.js'
import { registerUserContextIpc } from './user-context-ipc.js'
import { DESKTOP_GOAL_DELEGATION_METHODS, type DesktopGoalDelegationMethod } from '../shared/contracts.js'
import { createWorkspaceFileOperations } from './workspace-file-operations.js'
import { parseGoalDelegationParams, parseGoalDelegationResult, type GoalDelegationParamsMap } from '@agentmux/core/goal-delegation'
import { observeTerminalBrightness, terminalPaletteChanged, terminalPaletteForAppearance } from './terminal-theme.js'
import { exportThemeFile, writeThemeFile } from './theme-file-export.js'
import { themeObservation } from '@agentmux/host/theme-observation'
import { MoteAvatarSeriesOwner } from './mote-avatar-series.js'
import { MoteAvatarControl } from './mote-avatar-control.js'
import { createMoteAvatarWriter } from './mote-avatar-writer.js'
import type { MoteAvatarWriteParameterMap } from '@agentmux/core/mote-avatar-write'
import type { MoteAvatarSeriesParameterMap } from '@agentmux/core/mote-avatar-series'
import { readInputObservation, resolveToolkitWorkspacePath } from '@agentmux/core/control'
import { assertGoalDispatchReference, type GoalDispatchReference } from '../shared/goal-dispatch.js'
import { isDemandStoreError, parseDemandDispatchIntent, sameDemandDispatchIntent, type DemandDispatchIntent } from '@agentmux/demand'
import { resolveGoalsPreferences } from '@agentmux/host/goals-preferences'
import { assertGoalPmoIntent, goalPmoOperation, type GoalPmoIntent } from '@agentmux/host/goal-pmo-origin'
import { NotesStorageOwner } from './notes-storage-owner.js'
import { NOTES_WORKSPACE_ID, selectedNoteRecoveryRoots } from '@agentmux/host/notes-library'
import { DeliveryAttemptStore, parseDeliveryAttempt, type DeliveryAttempt } from '@agentmux/core'
import { SpaceObjectImages } from './space-object-images.js'
import type { SpaceObjectImageTarget, ObjectAvatarInput, ObjectAvatarRef } from '@agentmux/host/object-avatars'
import { homedir, hostname } from 'node:os'
import { FileUploadOwner } from '@agentmux/host/file-upload-owner'
import { GitPublicControl } from './git-public-control.js'
import { NoteTitleFileWriter } from '@agentmux/host/note-title-file-writer'
import { createNotebookObservationServices } from './notebook-observation-requests.js'
import { FileReadOwner } from '@agentmux/host/file-read-owner'
import { parseFileHistoryParams, parseFileHistoryResult, parseFileRestoreParams, parseFileRestoreResult, parseFileUndoParams, parseFileUndoResult } from '@agentmux/core/files'
import { registerMotePreferencesIpc } from './mote-preferences-ipc.js'
import { registerMoteDialogueIpc } from './mote-dialogue-ipc.js'
import { isMoteGroupMethod, parseMoteGroupParams } from '@agentmux/core/mote/group'
import { HtmlFilePreviews } from './html-file-previews.js'
import { WorkspaceMediaStreams } from './workspace-media-streams.js'
import { FilePreviewResources } from './file-preview-resources.js'
import { FileBookRealms } from './file-book-realms.js'
import { FileDiagramRenderer } from './file-diagram-renderer.js'
import { FileBuilds } from './file-builds.js'
import { TopicKnowledgeOwner } from '@agentmux/host/topic-knowledge'
import { locateObjectLinkHost, type SpatialLinkIngress } from './spatial-link-ingress.js'
import { formatAmuxObjectLink, parseAmuxObjectLink } from '@agentmux/core/sharing'
import type { WebFileIngress } from './web-file-ingress.js'
import type { WebUrlIngress } from './web-url-ingress.js'
import { executeBrowserDefaultControl, inspectDefaultBrowser, openDefaultBrowserSettings } from './browser-default.js'
import { TopicSpatialOwner } from '@agentmux/host/topic-spatial-owner'
import { AgentMuxNotebookStore, AgentMuxNotesStorage, type NotebookWrite } from '@agentmux/core/notebook-store'
import {AgentMuxSpatialStateStore,spatialCatalog} from '@agentmux/core/spatial-state'
import { displayLabel } from '@agentmux/core/spatial-graph'
import { NameChangeAudit, nameChangeRequests, desktopNameContext, unknownNameContext } from './name-change-audit.js'
import type { AgentMuxNameContext } from '@agentmux/core/control'
import { SCRATCH_WORKSPACE_ID, scratchWorkspaceFilePath } from '@agentmux/host/mote-model'
import { sessionReopenResult } from '../shared/session-reopen-result.js'
import { sessionLaunchResult } from '../shared/session-launch-result.js'
import { registerLauncherSkillsIpc } from './launcher-skills.js'
import { sessionInputWriteResult, sessionInputOperationResult } from '../shared/session-input-result.js'
import { sessionObservationResult } from '../shared/session-observation-result.js'
import { TERMINAL_BATCH_CHANNEL, TERMINAL_BATCH_INTERVAL_MS } from '../shared/terminal-batch.js'
import { sessionStopReply } from '../shared/session-stop-result.js'
import { sessionAgentLaunchResult } from '../shared/session-agent-launch-result.js'
import { BROWSER_TRAFFIC_CHANGED_CHANNEL, NATIVE_BROWSER_VISIBILITY_CHANNEL, NATIVE_BROWSER_INPUT_CHANNEL, NATIVE_OVERLAY_WARNING_CHANNEL } from '../shared/contracts.js'
import type { ContinuousProgressTarget } from '@agentmux/core'
import { inspectDesktopClient, observeWorkbenchUserState, registerLoadedIdentityIpc } from './client-observation.js'
import { nativeRuntimeRepairForWindow } from './native-runtime-repair.js'
import { readRuntimeVersion } from './startup-native-alignment.js'
import { inspectNotifications, clientNotificationsPort } from './notification-observation.js'
import { inspectMoteContext, moteContextEvidencePort } from './mote-context-observation.js'
import { createFocusObservation } from './focus-observation.js'
import { observeClientRpcSnapshot } from '@agentmux/host/snapshot-observation'
import { SessionHistoryObservationOwners } from './session-history-observation.js'
import { registerNodePublishingIpc } from './node-publishing-ipc.js'
import { readMeshDeviceLocation } from './mesh-device-location.js'
import { readMeshDeviceNode } from './mesh-device-node.js'
import { registerHostRoutesIpc } from './host-routes-ipc.js'
import { registerHostRuntimeObservationIpc } from './host-runtime-observation-ipc.js'
import { registerSearchIpc } from './search-ipc.js'
import { SessionHistoryReadOwners } from './session-history-read.js'
import { createResourceMetricsPort, observeRendererResources } from './resource-usage-control.js'
import { ToolkitOwner } from './toolkit-owner.js'
import { performanceLaunch } from './toolkit-asset.js'
import { registerToolkitIpc } from './toolkit-ipc.js'
import { registerDeviceManagementIpc } from './device-management-ipc.js'
import { resolvePerformancePreferences } from '../shared/toolkit-preferences.js'
import { projectBrowserControlEvent, projectBrowserControlOperation, projectBrowserControlResult } from './browser-completion-control.js'
import { WorkbenchUserStateStore } from './workbench-user-state.js'
import { parseWorkbenchInputArchiveQuery } from '../shared/workbench-user-state.js'
import type { DesktopLoadedRenderer, DesktopPackageIdentity } from '../shared/client-observation.js'
import { projectAppearance } from './project-appearance.js'
import { readBrowserOperationResult, type BrowserResultReadOptions } from '@agentmux/browser/model'
import { executeBrowserTaskControl } from './browser-task-control.js'
import { automationRuntimeFence, callAutomationWorkspace } from './automation-workspace-ipc.js'
import { browserScreenshotAccess } from './browser-screenshot.js'
import { createBrowserAutomationGate, type BrowserAutomationGatePorts } from './browser-automation-gate.js'
import { mintAgentSessionId, runProcess } from '@agentmux/core'
import { readCliCatalog, readCliHelp } from './cli-reference.js'
import { registerNativeDesktopIpc } from './native-desktop-ipc.js'
import { registerMeshMapLocationIpc } from './mesh-map-location-ipc.js'
import { registerScreenshotShortcut } from './screenshot-shortcut.js'
import { ScreenCapture } from './screen-capture.js'
import { saveScreenshotPng } from './screenshot-files.js'
import { ScreenshotPins } from './screenshot-pins.js'
import { ScreenshotSourcePicker } from './screenshot-source-picker.js'
import { ScreenshotCountdown } from './screenshot-countdown.js'
import { ScreenshotOriginalFiles } from './screenshot-original-files.js'
import { GlobalScreenshot } from './global-screenshot.js'
import { SystemScreenshotEditor } from './system-screenshot-editor.js'
import { CaptureSurface } from './capture-surface.js'
import { getDesktopNativeUiOwner, getNativeDesktopOwner } from './native-desktop-owner.js'
import { createNativeDesktopPublicOwner } from './native-desktop-public.js'
import { readBookmark } from './bookmark-file.js'
import { bookmarkKindForPath } from '../shared/bookmark-file.js'

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { localFileScope, localPathWithin } from '@agentmux/host/ordinary-files'

import {
  app,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  Notification,
  safeStorage,
  session,
  shell,
  BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import {
  AgentMuxControlServer,
  isAutomationHookMethod, parseAutomationHookParams,
  parseUserContextParams,
  connectAgentMuxRpc,
  defaultAgentMuxControlSocketPath,
  agentMuxRpcHttpOptions,
  AgentMuxError,
  AGENTMUX_CONTROL_SCHEMA_VERSION, parseAgentMuxControlRequest,
  type AgentPromptCondition,
  type AgentExecutorId,
  type AgentMuxControlRequest,
  type AgentMuxControlResult,
  type AgentMuxRunInputData,
  type AgentMuxAgentWriteInput
} from '@agentmux/core'
import type {
  AgentAttentionNotifyInput,
  AgentLaunchInput,
  AgentSessionControl,
  AppConfig,
  BrowserAnnotationMarker,
  BrowserControlReceipt,
  BrowserProfileBinding,
  BrowserPresentationGeometry,
  BrowserPresentationRegistration,
  BrowserPresentationCaptureAck,
  BrowserPresentationActivation,
  BrowserProfileClearSiteApproval, BrowserProfileDeleteApproval, BrowserProfileEdit,
  BrowserViewport,
  CreateWorktreeForBranchInput,
  WorkspaceBranchTarget,
  CreateWorkspaceInput,
  DesktopControlResponse,
  HostConfig,
  KeepOneOfFanOutInput,
  KeepOneOfFanOutOutcome,
  RemoveWorktreeInput,
  RemoveWorktreeOutcome,
  WorktreeRemovalNotice,
  RunFanOutInput,
  RunFanOutResult,
  SessionControl,
  SessionRecoveryRequest,
  SessionInputWriteResult,
  TerminalLaunchInput,
  WorkspaceFileWriteInput,
  WorkspaceRecord
} from '../shared/contracts.js'
import type {
  CreatePullRequestInput,
  GitBranchCompareInput,
  GitBranchDiffDescriptor,
  GitPullStrategy,
  GitDiscardReview,
  GitDiscardTarget,
  GitPushOptions,
  GitRemoteOptions
} from '../shared/git-contracts.js'
import type { AgentMuxControlErrorCode, AgentMuxInteractionResponse } from '@agentmux/core'
import type { SessionHistoryPageOptions } from '../shared/contracts.js'
import { AGENT_ATTENTION_ACTIVATE_CHANNEL, CONTROL_CANCEL_CHANNEL, CONTROL_REQUEST_CHANNEL, CONTROL_RESPONSE_CHANNEL, SESSION_HISTORY_OBSERVATION_CHANNEL, CONNECTION_METADATA_CHANGED_CHANNEL, CONNECTION_METADATA_OBSERVATION_CHANNEL, WORKSPACE_FILE_INVALIDATED_CHANNEL } from '../shared/contracts.js'
import { createAgentNotifier } from './agent-notifier.js'
import { ExternalBrowserBridge } from './browser-external-bridge.js'
import { ExternalBrowserOwner } from './browser-external-owner.js'
import { BrowserViewManager } from './browser-view-manager.js'
import { BrowserPageMenuPresentation } from './browser-page-menu-presentation.js'
import { BROWSER_PAGE_MENU_CHANNEL, type BrowserPageMenuChoice } from '../shared/browser-page-menu.js'
import { browserColdDescriptor, coldBrowserTargets } from './browser-cold-descriptor.js'
import { createBrowserProfileUsage } from './browser-profile-usage.js'
import { createBrowserProfileSiteData } from './browser-profile-site-data.js'
import { createBrowserProfileExitCheck } from './browser-profile-exit-check.js'
import { createBrowserProfileProxyAuth, createBrowserProfileProxyLoginHandler } from './browser-profile-proxy-auth.js'
import { BrowserSitePermissions } from './browser-site-permissions.js'
import { BrowserRecoveryPreviewStore } from './browser-recovery-preview.js'
import { BROWSER_LAST_SEEN_FAVICON_BATCH } from '../shared/browser-page-memory.js'
import type { BrowserRecoveryPreviewReadResult, BrowserRecoveryPreviewScope } from '../shared/browser-recovery-preview.js'
import { browserResourceLocations } from './browser-resource-directory.js'
import type { NativeOverlayRegion } from '../shared/native-overlay.js'
import {
  BrowserOperationFileStore,
  BrowserOperationJournal,
  BROWSER_OPERATION_JOURNAL_FILE,
  browserOperationAlreadyExistsError,
  BrowserRefLedgerStore,
  BrowserStepEvidenceStore,
  BrowserResultArtifactStore
} from '@agentmux/browser/operations'
import { browserRunResult } from '../shared/browser-run-result.js'
import { createHumanAccounts } from '@agentmux/connectors'
import { ipcResult } from '../shared/ipc-result.js'
import { BrowserDemonstrationFileStore, BrowserDemonstrationRecorder, BROWSER_DEMONSTRATION_FILE } from './browser-demonstration-recorder.js'
import { BrowserUploads } from './browser-uploads.js'
import { BrowserDownloads } from './browser-downloads.js'
import { BrowserTaskAssets, BrowserTaskAssetFileStore, BROWSER_TASK_ASSETS_FILE } from './browser-task-assets.js'
import type { BrowserTaskAssetRunInput, BrowserTaskContent, BrowserTaskBatchInput } from '../shared/browser-task-assets.js'
import { verifiedBrowserWorkspace } from './browser-workspace-binding.js'
import { BrowserProfileManager } from './browser-profile-manager.js'
import { BrowserInputHistoryStore } from './browser-input-history.js'
import { listBrowserInputHistoryWithAppearance } from './browser-input-history-memory.js'
import type { BrowserInputHistoryTarget, BrowserInputHistoryScope } from '../shared/browser-input-history.js'
import { nativeImageFromBrowserPng } from './browser-image.js'
import { savePastedImage } from './pasted-image-write.js'
import { readPastedImage } from './pasted-image-read.js'
import { ConfigStore } from './config-store.js'
import { ConfigOwner } from './config-owner.js'
import { resolveBrowserAgentControl } from '../shared/browser-agent-control.js'
import { registerThemeBootstrap, themeBootstrap } from './theme-bootstrap.js'
import { resolveTheme } from '@agentmux/client-ui/theme'
import { executeSettingsControl } from './settings-control.js'
import { SettingsHostsMaintenanceOwner } from './settings-hosts-maintenance.js'
import { checkSettingsHost, executeSettingsHostsControl } from './settings-hosts-control.js'
import { readHostCreationTrust, approveHostCreationTrust } from './settings-host-creation-trust.js'
import { readHostMessageTrust, approveHostMessageTrust } from './settings-host-message-trust.js'
import { approveOriginalOutbox } from './federated-message-approval.js'
import { SettingsHostsInstallOwner } from './settings-hosts-install.js'
import { SettingsHostsUpgradeOwner } from './settings-hosts-upgrade.js'
import { RemoteCoreUpgradeManager, RemoteCoreInstallManager, type RemoteCoreInstallExpected, type RemoteCoreUpgradeExpected } from '@agentmux/core'
import { executeSettingsExecutorRefreshControl, refreshSettingsExecutor } from './settings-executor-refresh-control.js'
import { executeSettingsResourcesControl } from './settings-resources-control.js'
import { executeSettingsBrowserControl, forgetBrowserAppLink } from './settings-browser-control.js'
import { prepareBrowserAgentWorkspace } from './browser-agent-workspace.js'
import { executeBrowserProfileControl, isBrowserProfileControlRequest } from './browser-profile-control.js'
import { createBrowserProfileNetworkControl } from './browser-profile-network-control.js'
import { APP_LINK_SCHEME_CHOICES, BROWSER_FIND_MAX_LENGTH, CONFIG_CHANGED_CHANNEL, RUNTIME_BINDING_SAVE_STEP, RUNTIME_MEMBERSHIP_READ_STEP, SAVED_TERMINAL_READ_STEP, type AppLinkSchemeChoice, type BrowserZoomStep } from '../shared/contracts.js'
import { stepInterfaceZoom, type ZoomCommands } from './zoom-commands.js'
import { projectedMessagePort } from './projected-message.js'
import { DesktopControlIpcBridge } from './control-ipc-bridge.js'
import { normalizeExternalUrl } from './external-url.js'
import { assertAppDocumentSender, isAppDocumentSender } from './ipc-sender-trust.js'
import type { AppDocumentSources } from './workbench-document-sources.js'
import { executeCrashLogControl, requestCrashLogReveal } from './crash-log-access.js'
import { FileObservationRegistry } from './file-observation-registry.js'
import { runOwnerDisposals } from './owner-disposal.js'
import { RuntimeController, desktopTemplateProviderCatalog } from './runtime-controller.js'
import { desktopBusinessSocketPath } from './desktop-host.js'
import { ScratchTopics } from './scratch-topics.js'
import type { MoteAvatarInput, MoteAvatarRef } from '../shared/mote-avatars.js'
import { configWithRuntimeBindings, confirmRuntimeConfig, saveRuntimeConfig } from './runtime-config-transaction.js'
import { originalNativeFileResource, sourceFileNativeHost, type FileActionLocation } from '../shared/source-files.js'
import { WorkspaceFiles, workspaceFileObserverCount, LOCAL_WORKER_SOURCE } from './workspace-files.js'
import { NoteFileWriter } from '@agentmux/host/note-file-writer'
import { recallCopyFiles } from './recall-copy-source.js'
import { NotebookCopyOwner } from '@agentmux/host/notebook-copy-owner'

import { WorktreeService } from './worktree-service.js'
import { WorktreeCloseoutOwner } from './worktree-closeout.js'
import { worktreeExecutionReferences } from './worktree-execution-references.js'
import { runFanOutRequest } from './fanout-request.js'
import { createSpaceZoneResource } from './space-zone-resources.js'
import type { SpaceZoneResourceInput } from '../shared/space-addresses.js'
import { sessionSnapshotPayload } from './session-snapshot-payload.js'
import { rebindLocalFolder } from './workspace-rebind.js'
import { checkLocalFolder } from './workspace-folder-location.js'
import { projectMigrations } from './project-migration.js'
import { readProjectBackups } from './project-backup-reader.js'
import { backUpProjectWorkface } from './project-migration-backup.js'
import { executeSettingsWorkspaceAddControl, registerWorkspace } from './settings-workspace-add-control.js'
import { GitService } from './git-service.js'
import { GhService } from './gh-service.js'

function workspace(config: AppConfig, id: string, expectedResource?: import('@agentmux/core/mote-preferences').MotePreferencesTarget['expectedResource']): WorkspaceRecord {
  const item = config.workspaces.find((entry) => entry.id === id)
  if (!item) throw new Error(`Unknown workspace: ${id}`)
  if (expectedResource !== undefined) {
    const expected = expectedResource
    if (!expected || expected.hostId !== item.hostId || expected.workspaceId !== item.id || expected.workspacePath !== item.path)
      throw new Error('The original Club resource changed. Keep its existing preparation and work; no replacement directory was selected.')
  }
  return item
}

export async function openExternalFromRenderer(
  event: Pick<IpcMainInvokeEvent, 'sender'>,
  renderer: WebContents,
  rawUrl: string
): Promise<void> {
  if (event.sender !== renderer) throw new Error('Untrusted external URL sender')
  await shell.openExternal(normalizeExternalUrl(rawUrl))
}

export async function registerIpc(args: {
  window: BrowserWindow
  appDocumentSources(): AppDocumentSources
  workbenchWindows: WorkbenchWindows
  configStore: ConfigStore
  initialConfig: AppConfig
  runtime: RuntimeController
  applicationAccess: AgentMuxApplicationAccessOwner
  workbenchUserState: WorkbenchUserStateStore
  workbenchCloseOwner?: WorkbenchCloseOwner
  storageRecoveryExports?: DesktopStorageRecoveryExports
  runtimeIdentityRecovery?: ReturnType<typeof import('./local-runtime-recovery.js').localRuntimeRecovery>
  meshIdentity?: ReturnType<typeof localMeshIdentity>

  workspaceFiles?: WorkspaceFiles
  scratchTopics: ScratchTopics
  environmentWarning?: () => string | undefined
  onRendererUpdateReady?: (token: string) => void
  onRendererStartupFailure?: (input: unknown) => boolean
  webLinks?: WebUrlIngress
  webFiles?: WebFileIngress
  spatialLinks?: SpatialLinkIngress
  zoomCommands?: ZoomCommands
  performanceScene?: PerformanceSceneOwner
  storage?: import('@agentmux/core/storage-inventory').StorageInventory
  appMemory?: import('./app-memory-evidence.js').AppMemoryEvidenceOwner
  performanceHeap?: RendererHeapSnapshotOwner
  clientIncidents?: ClientIncidentArchive
  loadedAppVersion?: string
  loadedPackage?: DesktopPackageIdentity | null
  loadedRenderer?: () => DesktopLoadedRenderer | null
  resourceProbeTerminalReader?: (read: import('./resource-probe.js').ResourceProbeTerminalReader) => void
}): Promise<() => Promise<void>> {
  const contents = args.window.webContents
  const capsuleClient: CapsulePort = { call: async (method, params) =>
    await callCapsuleFromApp(args.runtime.callOriginalCore.bind(args.runtime), method, params) as never }
  const capsuleReplies = new CapsuleReplyAuthority(capsuleClient, args.runtime)
  const agentLearningAuthority = new AgentLearningAuthority(args.runtime)
  const spatialState = new AgentMuxSpatialStateStore()
  const workbenchUserState = args.workbenchUserState
  const nameAudit = new NameChangeAudit(spatialState)
  args.scratchTopics.setNameAudit(nameAudit)
  let config = args.initialConfig
  const initialPalette = terminalPaletteForAppearance(config.appearance, nativeTheme.shouldUseDarkColors)
  args.runtime.setTerminalViewColors({
    foreground: initialPalette.foreground,
    background: initialPalette.background
  })
  const updateTerminalBrightness = () => {
    args.window.setBackgroundColor(resolveTheme(config.appearance, nativeTheme.shouldUseDarkColors).variant.colors.background)
    if (config.appearance.terminalTheme !== 'workspace') return
    const palette = terminalPaletteForAppearance(config.appearance, nativeTheme.shouldUseDarkColors)
    args.runtime.setTerminalViewColors({ foreground: palette.foreground, background: palette.background })
  }
  const initialRuntime = await args.runtime.prepare(config)
  const incidentIpc = args.clientIncidents ? new ClientIncidentIpcOwner({ archive: args.clientIncidents, contents,
    windowId: args.window.id, generation: () => args.runtime.rendererGeneration(contents),
    buildId: () => args.loadedPackage?.sourceCommit ?? null, rendererBuildId: () => args.loadedRenderer?.()?.id ?? null }) : null
  const runtimeIncidents = incidentIpc && args.clientIncidents
    ? new ClientIncidentRuntimeOwner(args.runtime, args.clientIncidents, incidentIpc.mainProducer()) : null
  let initialBindingError: unknown
  try {
    const bound = configWithRuntimeBindings(config, initialRuntime)
    if (bound !== config) config = await args.configStore.save(bound)
  } catch (error) { initialBindingError = error }
  try { args.runtime.commit(initialRuntime) }
  catch (error) { runtimeIncidents?.dispose(); throw error }
  // Directory metadata maintenance is advisory and never holds up the original Runtime/input.
  const scratchForIdentity = config.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
  if (scratchForIdentity) void Promise.resolve().then(() => args.scratchTopics.normalizeDirectoryIdentities(scratchForIdentity, { shortenMotes: true }))
    .catch(error => process.stderr.write(`Directory identity startup maintenance: ${String(error)}\n`))
  if (initialBindingError) args.runtime.reportBindingSaveFailure(initialRuntime, initialBindingError)
  let releaseExecutorConfigEdit: (() => void) | undefined
  let toolkit: ToolkitOwner
  let fileBuilds: FileBuilds | undefined
  const configOwner = new ConfigOwner({
    nameAudit,
    read: () => config,
    prepare: (current, next) => toolkit.prepareConfig(current, next),
    recoverSaved: async () => {
      const actual = await args.configStore.readSaved()
      const release = await args.runtime.reserveExecutorConfigEdit(config, actual)
      try {
        const saved = await confirmRuntimeConfig({ runtime: args.runtime, configWriter: args.configStore, saved: actual })
        releaseExecutorConfigEdit = release
        return saved
      } catch (error) { release(); throw error }
    },
    save: async (next, writeAttempted) => {
      const validated = args.configStore.validate(next)
      const release = await args.runtime.reserveExecutorConfigEdit(config, validated)
      try {
        const saved = await saveRuntimeConfig({ runtime: args.runtime, configWriter: args.configStore, next: validated, writeAttempted })
        // Keep the reservation until the sole owner publishes the new authoritative config.
        releaseExecutorConfigEdit = release
        return saved
      } catch (cause) { release(); throw cause }
    },
    publish: (saved) => {
      const paletteChanged = terminalPaletteChanged(saved.appearance, config.appearance)
      for (const previous of config.workspaces) {
        const next = saved.workspaces.find(item => item.id === previous.id)
        if (!next || next.hostId !== previous.hostId || next.path !== previous.path) fileBuilds?.invalidateWorkspace(previous.id)
      }
      config = saved
      args.window.setBackgroundColor(resolveTheme(saved.appearance, nativeTheme.shouldUseDarkColors).variant.colors.background)
      releaseExecutorConfigEdit?.()
      releaseExecutorConfigEdit = undefined
      if (paletteChanged) {
        const palette = terminalPaletteForAppearance(saved.appearance, nativeTheme.shouldUseDarkColors)
        args.runtime.setTerminalViewColors({ foreground: palette.foreground, background: palette.background })
      }
      if (!args.window.isDestroyed() && !contents.isDestroyed()) contents.send(CONFIG_CHANGED_CHANNEL, saved)
    }
  })
  const appBrandIcon = bindAppBrandIcon(configOwner, { platform: process.platform, images: nativeImage, dock: app.dock, window: args.window,
    reportIssue: issue => { if (!contents.isDestroyed()) contents.send('ui:appIconIssue', issue) } })
  const fileObservations = new FileObservationRegistry()
  const notesStorage = new AgentMuxNotesStorage(undefined, undefined, { beforeSourceCleanup: async changes => { await notesStorageOwner.confirmResources(await notesStorage.inspect()); for (const change of changes) await fileObservations.unobserve(change.from.workspaceId + '\0' + change.from.path) } })
  const notesStorageOwner = new NotesStorageOwner(configOwner, spatialState, snapshot => { if (!args.window.isDestroyed() && !contents.isDestroyed()) contents.send('notesStorage:changed', notesStorageInspection(snapshot)) }, notesStorage)
  const notesStorageReady = notesStorageOwner.initialize().catch(error => process.stderr.write('Notes directory recovery remains available: ' + String(error) + '\n'))
  const maintenance = new RemoteCoreUpgradeManager({ stateDirectory: join(app.getPath('userData'), 'remote-core-upgrades') })
  const migrateProjects = projectMigrations({ config: configOwner, runtime: args.runtime,
    backup: (source, workspaces) => backUpProjectWorkface(join(app.getPath('userData'), 'project-backups'), source, workspaces, spatialState, workbenchUserState) })
  const hostUpgrades = new SettingsHostsUpgradeOwner(maintenance, configOwner, args.runtime, join(app.getPath('userData'), 'remote-core-upgrade-adoptions.json'))
  const hostInstalls = new SettingsHostsInstallOwner(new RemoteCoreInstallManager({
    stateDirectory: join(app.getPath('userData'), 'remote-core-upgrades'), artifact: () => maintenance.artifact()
  }), configOwner, args.runtime, join(app.getPath('userData'), 'remote-core-install-adoptions.json'))
  const hostMaintenance = new SettingsHostsMaintenanceOwner(join(app.getPath('userData'), 'host-maintenance-requests'), configOwner, hostInstalls, hostUpgrades)
  toolkit = new ToolkitOwner({ openRunPort: () => args.runtime.toolkitRunPort(), launch: performanceLaunch,
    inspectCreation: (prepared, includeRetirementBlocker) => args.runtime.inspectToolkitCreation(prepared, includeRetirementBlocker),
    retireTuiCreation: (prepared, runtimeId) => args.runtime.retireToolkitTuiCreation(prepared, runtimeId),
    config: configOwner, receiptPath: join(app.getPath('userData'), 'toolkit-receipts.json'),
    enabled: () => resolvePerformancePreferences(configOwner.current).enabled })
  const releaseToolkitConfiguration = configOwner.subscribe(() => toolkit.configurationChanged())
  const releaseToolkitRuntime = args.runtime.observeCoreEvents(['connection-state', 'connection-observation'], (hostId, event) => {
    if (hostId === 'local' && (event.type === 'connection-state' || event.type === 'connection-observation') &&
        event.state === 'restored' && event.observationOrigin?.kind === 'runtime-connection') {
      // The transport can serve an exact Run before unrelated Session observation completes.
      void toolkit.runtimeRestored().catch(error => process.stderr.write('Toolkit recovery remains unconfirmed: ' + String(error) + '\n'))
    }
  })
  void toolkit.load().catch(error => process.stderr.write('Toolkit loading remains unconfirmed: ' + String(error) + '\n'))
  const files = args.workspaceFiles ?? new WorkspaceFiles((id) => args.runtime.executionHost(id), {
    primaryMoteWorkspace: async () => config.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
  })
  const htmlPreviews = new HtmlFilePreviews(files, id => config.workspaces.find(item => item.id === id))
  const mediaStreams = new WorkspaceMediaStreams(files, id => config.workspaces.find(item => item.id === id))
  const fileSources = new WorkspaceFileSources(files, id => config.workspaces.find(item => item.id === id))
  const comicArchives = new WorkspaceCbrArchives(fileSources)
  const bookRealms = new FileBookRealms(fileSources, comicArchives)
  const releaseFileSources = () => { bookRealms.releaseCaller(contents.id); void fileSources.releaseCaller(contents.id).catch(error => process.stderr.write('File source cleanup failed: ' + String(error) + '\n')) }
  const previewResources = new FilePreviewResources(files, id => config.workspaces.find(item => item.id === id))
  const diagramPreviews = new FileDiagramRenderer()
  const builds = fileBuilds = new FileBuilds(id => args.runtime.executionHost(id), id => config.workspaces.find(item => item.id === id), files)
  const releaseHtmlPreviews = () => { htmlPreviews.releaseAll(); previewResources.cancelAll(); diagramPreviews.cancelAll(); void builds.releaseAll() }
  let channelMetadata: ReturnType<typeof registerConnectorIpc> | undefined
  const releaseRendererResources = () => { controlBridge.dispose(); releaseHtmlPreviews(); mediaStreams.releaseAll(); releaseFileSources(); channelMetadata?.releaseReaders() }
  const releaseNavigatedHtmlPreviews = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => {
    if (mainFrame) {
      // A same-document navigation (an anchor, pushState) keeps every playing media element, so their leases stay.
      if (!inPlace) { controlBridge.dispose(); mediaStreams.releaseAll(); releaseFileSources(); channelMetadata?.releaseReaders() }
      releaseHtmlPreviews()
    }
  }
  const deliveryAttempts = { hostId: 'local', store: new DeliveryAttemptStore(join(app.getPath('userData'), 'client-delivery-attempts'), { clientJournal: true }) }
  const worktrees = new WorktreeService((id) => args.runtime.executionHost(id), { save: (next, expected) => configOwner.edit(expected, next) })
  const worktreeCloseout = new WorktreeCloseoutOwner({ config: configOwner, spatial: spatialState, worktrees,
    prepare: async () => {
      const result = await controlBridge.execute({ operation: 'worktree.closeout.prepare', requestId: mintObjectId() })
      if (result.operation !== 'worktree.closeout.prepare' || result.diskDurability !== 'confirmed') throw new Error('Original workface save is unconfirmed. Keep the directory and retry after restoring its workface.')
    },
    executionReferences: async workspace => {
      const host = args.runtime.rpcClients().find(item => item.hostId === workspace.hostId)
      if (!host) throw new Error('The original Runtime Host is unavailable.')
      return await worktreeExecutionReferences(workspace, host.client)
    }
  })
  const git = new GitService((id) => args.runtime.executionHost(id))
  const publicGit = new GitPublicControl({ config: () => config, git, worktrees, closeWorktree: input => worktreeCloseout.publicClose(input) })
  // `git` is handed in rather than let GhService build its own: the PR readiness read asks git and gh
  // about the same repository in one breath, and two separately-constructed services could resolve a
  // workspace's host differently.
  const gh = new GhService((id) => args.runtime.executionHost(id), git)
  const browserProfiles = new BrowserProfileManager()
  browserProfiles.storage.setConfirmationHandler(input => confirmProfileStorage(input, args.window, browserProfiles.listProfiles().find(profile => profile.id === input.profileId)))
  browserProfiles.cookieFiles.setFileOwner(createProfileCookieFileIo({files,workspace:resource=>{
    const actual=workspace(config,resource.workspaceId)
    if(actual.hostId!==resource.hostId||actual.path!==resource.workspacePath)throw new Error('The exact Cookie Workspace file resource changed.')
    return actual
  },revealLocal:path=>shell.showItemInFolder(path)}))
  browserProfiles.cookieFiles.setConfirmationHandler((request,signal)=>confirmProfileCookieFile(request,signal,args.window,browserProfiles.listProfiles().find(p=>p.id===request.profileId)))
  browserProfiles.extensions.setConfirmationHandler(async ({ kind, review, localSourcePath, onlineSource }) => {
    const profile = browserProfiles.listProfiles().find(profile => profile.id === review.profileId)
    if (!profile || profile.revision !== review.expectedRevision || args.window.isDestroyed()) return false
    const verb = kind === 'remove' ? 'Remove' : kind === 'update' ? 'Update' : 'Install'
    const permissions = [...review.permissions.api.map(value => 'API: ' + value), ...review.permissions.hosts.map(value => 'Host: ' + value),
      ...review.permissions.contentScripts.map(value => 'Content: ' + value), ...review.permissions.optional.map(value => 'Optional: ' + value)]
    const answer = await dialog.showMessageBox(args.window, { type: 'warning', buttons: ['Cancel', verb + ' extension'], defaultId: 0, cancelId: 0,
      message: `${verb} “${review.name}” in “${profile.label}”?`,
      detail: `Version ${review.version} · ${review.source.label}\n${localSourcePath ? 'Local source: ' + localSourcePath + '\n' : ''}${onlineSource ? 'Online source: ' + onlineSource + '\n' : ''}${review.source.retrieval ? 'Package host: ' + review.source.retrieval.origin + '\n' : ''}${review.source.signature === 'package-verified' ? 'Package signature verified; publisher trust is not established.' : 'This package has no verified signature.'}\n\n${permissions.length ? permissions.join('\n') : 'No declared extension permissions.'}\n\n${kind === 'update' ? 'New permission scope:\n' + (review.addedPermissions.join('\n') || 'No added permissions.') + '\n\n' : ''}File access remains off. Extension support depends on the host; loading does not guarantee every Chrome API. Profile sign-ins and Browser input remain.` })
    return answer.response === 1
  })
  // Every page, child windows included, keeps WebRTC on its Profile's proxy; one hook instead of every creation site.
  const observeProfileContents = (_event: unknown, contents: WebContents): void => browserProfiles.sessions.observe(contents)
  app.on('web-contents-created', observeProfileContents)
  // A Profile's proxy sign-in is answered here only, for that Profile's own proxy; the password stays in Main.
  const profileProxyAuth = createBrowserProfileProxyAuth({
    crypto: { available: () => safeStorage.isEncryptionAvailable(), encrypt: text => safeStorage.encryptString(text), decrypt: data => safeStorage.decryptString(data) },
    path: join(app.getPath('userData'), 'browser-profile-proxy-auth.json'),
    profileOfSession: target => browserProfiles.profileOfSession(target),
    proxyOf: profileId => browserProfiles.proxyOf(profileId),
    configurationRevision: profileId => browserProfiles.configurationRevision(profileId),
    // The original owner retains the issue; Browser snapshots publish it without changing page health.
    report: profileId => browsers.refreshProfileProxySignIn(profileId)
  })
  const answerProfileProxy = createBrowserProfileProxyLoginHandler({
    profileOfSession: target => browserProfiles.profileOfSession(target),
    proxyOf: profileId => browserProfiles.proxyOf(profileId),
    answerProxyTransport: (target, authInfo, callback) => browserProfiles.sessions.answerProxyTransport(target, authInfo, callback),
    proxyAuth: profileProxyAuth
  })
  app.on('login', answerProfileProxy)
  browserProfiles.bindProxyCredentialsBeforeNetworkChange = profileId => profileProxyAuth.bindCurrentProxy(profileId)
  // A sign-in belongs to one Profile's proxy: forget it when that Profile is gone or no longer uses a proxy.
  // This listens to every committed list, so the GUI, the public CLI and deletion all reach it.
  const disposeProfileProxyAuthSync = browserProfiles.onChange(({ profiles }) => {
    const proxied = new Set([...profiles, ...browserProfiles.listTrashedProfiles()].filter(profile => profile.network?.mode === 'proxy').map(profile => profile.id))
    // Incomplete legacy deletion facts cannot authorize discarding their remaining credentials.
    for (const profileId of browserProfiles.listLegacyPendingDeletes()) proxied.add(profileId)
    void profileProxyAuth.forgetExcept(proxied).catch(error => console.warn('A Browser Profile proxy sign-in could not be forgotten; it is kept until the next change.', error instanceof Error ? error.message : String(error)))
  })
  void browserProfiles.initialize().catch(error => {
    // Profile metadata is a Browser service failure, not authority to stop healthy Agents or
    // prevent the host from loading. The manager retains the cause for Browser requests below.
    process.stderr.write(`browser_profile_initialization_failed=${JSON.stringify(error instanceof Error ? error.message : String(error))}\n`)
  })
  const browserInputHistory = new BrowserInputHistoryStore(join(app.getPath('userData'), 'browser-input-history'))
  const browserRecoveryPreviews = new BrowserRecoveryPreviewStore(join(app.getPath('userData'), 'browser-recovery-previews'))
  let browserHistoryRetry: ReturnType<typeof setInterval> | undefined
  const browserOperationJournal = new BrowserOperationJournal(
    new BrowserOperationFileStore(join(app.getPath('userData'), BROWSER_OPERATION_JOURNAL_FILE)),
    { onPersistenceChange: status => {
      if (contents.isDestroyed()) return
      if (status?.kind === 'write') {
        browserHistoryRetry ??= setInterval(() => { void browserOperationJournal.retryPersistence() }, 30_000).unref()
      } else {
        clearInterval(browserHistoryRetry)
        browserHistoryRetry = undefined
      }
      contents.send('browser:historyPersistenceChanged', status)
    } }
  )
  await browserOperationJournal.ready()
  const browserDemonstrations = new BrowserDemonstrationRecorder(
    new BrowserDemonstrationFileStore(join(app.getPath('userData'), BROWSER_DEMONSTRATION_FILE))
  )
  // One payload/ledger owner is consumed by both actual page transports.
  const browserRefs = new BrowserRefLedgerStore(join(app.getPath('userData'), 'browser-ref-ledger.json'))
  const browserEvidence = new BrowserStepEvidenceStore(join(app.getPath('userData'), 'browser-step-evidence'))
  const browserResults = new BrowserResultArtifactStore(join(app.getPath('userData'), 'browser-results'))
  const browserUploads = new BrowserUploads(join(app.getPath('userData'), 'browser-uploads'), files, id => workspace(config, id))
  const externalBridge = new ExternalBrowserBridge(join(app.getPath('userData'), 'browser-external-targets.json'), () => {
    if (!contents.isDestroyed()) contents.send('browser:targetsChanged')
  }, (browserId, navigationId) => {
    void browserUploads.releaseDocument(browserId, navigationId).catch(error => console.warn('Selected-file snapshots could not be released after the original document ended:', error))
  })
  await externalBridge.ready()
  const externalBrowsers = new ExternalBrowserOwner(externalBridge, { journal: browserOperationJournal,
    refs: browserRefs, evidence: browserEvidence, results: browserResults, uploads: browserUploads,
    validateScreenshot: image => { nativeImageFromBrowserPng(image, bytes => nativeImage.createFromBuffer(bytes)) } })
  const browsers: BrowserViewManager = new BrowserViewManager(args.window, browserProfiles, browserRefs, {
    // Read the current owner fact so a remembered answer or explicit Forget takes effect immediately.
    rememberedSchemes: async () => config.browser.appLinkSchemes ?? {},
    rememberScheme: async (scheme, choice) => {
      // Only the native human choice creates this answer; Settings exposes Forget, never an allow setter.
      await configOwner.update((current) => ({
        ...current,
        browser: { ...current.browser, appLinkSchemes: { ...current.browser.appLinkSchemes, [scheme]: choice } }
      }))
    },
    // Browser and Popup have already authorized this handoff through their original app-link owner.
    openExternal: async (target, source) => {
      if (/^amux:/iu.test(target)) {
        return openDesktopObjectLink(args.spatialLinks, browsers, target, source)
      }
      // Keep Electron's native receiver for third-party applications.
      return shell.openExternal(target)
    }
  }, browserOperationJournal, browserEvidence, browserResults, browserDemonstrations,
  new BrowserTaskAssets(new BrowserTaskAssetFileStore(join(app.getPath('userData'), BROWSER_TASK_ASSETS_FILE)), { nameAudit }),
  new BrowserDownloads(join(app.getPath('userData'), 'browser-downloads'), files, id => workspace(config, id)),
  browserUploads, () => resolveBrowserAgentControl(configOwner.current.browser.agentControl), browserRecoveryPreviews,
  {}, browserAgentAuthority(args.runtime), () => configOwner.current.browser.newPagePlacement)
  const pageMenus = new BrowserPageMenuPresentation(window => args.workbenchWindows.documentForWindow(window),
    event => { if (!contents.isDestroyed()) contents.send(BROWSER_PAGE_MENU_CHANNEL, event) })
  browsers.pageMenus = pageMenus
  browsers.onPageAppearance = (scope, requestedUrl, appearance) => browserInputHistory.decorate(scope, requestedUrl, appearance)
  browsers.sitePermissions = new BrowserSitePermissions(join(app.getPath('userData'), 'browser-site-permissions.json'), id => browsers.refreshSitePermissions(id))
  browserProfiles.cleanupPurgedIdentity = async profileId => {
    let credentialCleanup: 'confirmed' | 'unknown' = 'unknown', permissionCleanup: 'confirmed' | 'unknown' = 'unknown'
    try { await profileProxyAuth.clear(profileId); credentialCleanup = 'confirmed' } catch { /* Its original encrypted owner retains its bytes and reports this independent unknown. */ }
    try { await browsers.sitePermissions!.forgetProfile(profileId); permissionCleanup = 'confirmed' } catch { /* Keep the original permission owner's bytes when its cleanup is unavailable. */ }
    let previewsRemoved = false
    try { previewsRemoved = (await browserRecoveryPreviews.clearProfile(profileId)).status === 'removed' }
    catch { /* Keep storage diagnostics out of the durable purge receipt. */ }
    return { credentialCleanup, permissionCleanup, ...(previewsRemoved ? {} : {
      warning: 'The Profile was deleted. Cleanup of its recovery previews and saved page memory is unconfirmed.'
    }) }
  }
  browsers.profileProxySignInIssue = profileId => profileProxyAuth.issue(profileId)
  const releaseRetiredBrowserAgents = releaseBrowserAgentsOnRetirement(args.runtime, browsers)
  const disposeBrowserFeedbackPreferences = configOwner.subscribe((saved, previous) => {
    if (JSON.stringify(saved.browser.agentControl) !== JSON.stringify(previous.browser.agentControl)) browsers.refreshAgentFeedback()
  })
  const capsulePresentationPorts = {
    graph: async () => (await spatialState.read())?.graph ?? null,
    current: (id: string) => browsers.capsuleWorkface(id), ensure: (id: string) => ensureBrowser(id),
    hasOccurrence: (id: string, reference: import('../shared/object-link-source.js').ObjectLinkOccurrence) => browsers.hasBrowserOccurrence(id, reference),
    recordOpen: (id: string, capsuleId: string, operationId: string, objectLink?: string) => browsers.recordCapsuleOpen(id, capsuleId, operationId, objectLink),
    execute: (request: AgentMuxControlRequest, signal?: AbortSignal) => executeControl(request, undefined, signal),
    observe: async (signal?: AbortSignal) => {
      const result = await controlBridge.execute({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
        requestId: mintObjectId(), operation: 'inspect.client' }, signal)
      if (result.operation !== 'inspect.client') throw new Error('The original Workbench observation is unconfirmed.')
      return result.observation
    }, original: args.runtime.callOriginalCore.bind(args.runtime)
  }
  const remoteCapsules = createRemoteCapsulePresentation({ ...capsulePresentationPorts,
    acquire: (target, signal) => args.runtime.capsuleHost(target, signal) })
  const capsulePages = capsulePageChrome({ local: capsuleClient, remote: (source, id) => remoteCapsules.client(source, id),
    source: async id => {
      const current = browsers.capsuleId(id)
      const remote = browsers.capsuleRemote(id)
      if (current) return { capsuleId: current, ...(remote ? { remote } : {}) }
      const saved = browserColdDescriptor((await spatialState.read())?.graph ?? null, id)
      if (!saved.capsuleId) throw new Error('This saved Browser has no original Capsule owner. Its page is retained.')
      return { capsuleId: saved.capsuleId, ...(saved.capsuleRemote ? { remote: saved.capsuleRemote } : {}) }
    } })
  const capsuleDocuments = capsuleDocumentIpc({ browsers, capsules: capsuleClient,
    remoteCapsules: (source, id) => remoteCapsules.client(source, id), theme: () => {
    const theme = themeBootstrap(configOwner.current.appearance, nativeTheme.shouldUseDarkColors)
    return { mode: theme.mode, tokens: theme.variables }
  } })
  browsers.capsuleDocumentReady = id => { void capsuleDocuments.pushTheme(id) }
  const updateCapsuleThemes = () => {
    for (const id of browsers.capsuleDocumentIds()) void capsuleDocuments.pushTheme(id)
  }
  const disposeCapsuleAppearance = configOwner.subscribe((saved, previous) => {
    if (saved.appearance !== previous.appearance) updateCapsuleThemes()
  })
  nativeTheme.on('updated', updateCapsuleThemes)
  const appCaptureSource = new AppCaptureSource(args.workbenchWindows, browsers, notice => notifier.announce(notice))
  const appRecordings = new AppRecordingOwner({ directory: join(app.getPath('userData'), 'workface-captures'), prepare: appCaptureSource.prepare.bind(appCaptureSource) })
  const browserInputContextPorts = createBrowserInputContextPorts({ hostId: deliveryAttempts.hostId,
    browsers, home: app.getPath('home'), directory: join(app.getPath('userData'), 'browser-input-context'),
    createFromBuffer: bytes => nativeImage.createFromBuffer(bytes) })
  const inputContextCaptures = browserInputContextPorts.captures
  const ensureBrowser = (id: string, input?: Parameters<BrowserViewManager['restore']>[1], expectedProfileId?: string) => browsers.ensure(id, async () => {
    let saved = browserColdDescriptor((await spatialState.read())?.graph ?? null, id)
    if (expectedProfileId !== undefined && (saved.mode !== 'normal' || saved.profileId !== expectedProfileId || saved.capsuleId)) throw new Error('The saved Browser Profile differs from this explicit task target. No native page was admitted.')
    workspace(config, saved.workspaceId)
    if (saved.mode !== 'private' && !saved.capsuleId) {
      await browserProfiles.initialize()
      // Profile IO must not revive a Region removed while this consumer was waiting.
      saved = browserColdDescriptor((await spatialState.read())?.graph ?? null, id)
      if (expectedProfileId !== undefined && (saved.mode !== 'normal' || saved.profileId !== expectedProfileId || saved.capsuleId)) throw new Error('The saved task target Profile changed during preparation. Its original data is retained.')
      workspace(config, saved.workspaceId)
    }
    if (saved.capsuleRemote) saved = await remoteCapsules.restore(saved)
    else if (saved.capsuleId) saved = resolveCapsuleColdDocument(saved, await capsuleClient.call('capsule.inspect', { capsuleId: saved.capsuleId }))
    return saved
  }, input)
  browsers.prepareTaskTarget = async (id, profileId) => { await ensureBrowser(id, undefined, profileId) }
  const savedRecoveryPreviewScope = (graph: Parameters<typeof browserColdDescriptor>[0], id: string): BrowserRecoveryPreviewScope | null => {
    const saved = browserColdDescriptor(graph, id)
    if (saved.mode === 'normal' && !saved.profileId) return null
    return saved.mode === 'private'
      ? { browserId: id, workspaceId: saved.workspaceId, mode: 'private', profileId: null }
      : { browserId: id, workspaceId: saved.workspaceId, mode: 'normal', profileId: saved.profileId! }
  }
  const resolveRecoveryPreviewScope = async (id: string): Promise<BrowserRecoveryPreviewScope | null> => {
    const original = browsers.recoveryPreviewScope(id)
    if (original) return original
    const savedState = await spatialState.read()
    // A live/released owner created during the disk read remains the identity authority.
    return browsers.recoveryPreviewScope(id) ?? savedRecoveryPreviewScope(savedState?.graph ?? null, id)
  }
  // One automation gate: decided by who asks (an Agent caller or a person), not by which handler runs.
  const browserAccess: BrowserAutomationGatePorts = {
    automation: () => config.browser.agentAutomation === true,
    profileOf: async id => {
      // An external tab and a private page have no saved Profile; a Capsule has its own container.
      if (externalBrowsers.has(id)) return null
      const live = browsers.recoveryPreviewScope(id)
      if (live) return live.mode === 'normal' ? live.profileId : null
      const saved = browserColdDescriptor((await spatialState.read())?.graph ?? null, id)
      if (saved.mode === 'private' || saved.capsuleId) return null
      // A saved normal page without a Profile id restores into the default Profile, so that is the one to ask.
      if (saved.profileId) return saved.profileId
      await browserProfiles.initialize()
      return browserProfiles.defaultProfileId()
    },
    agentAccess: profileId => {
      const profile = browserProfiles.listProfiles().find(candidate => candidate.id === profileId)
      return profile === undefined ? undefined : profile.agentAccess !== false
    }
  }
  const browserAutomation = createBrowserAutomationGate(browserAccess)
  const screenshots = browserScreenshotAccess(createBrowserAutomationGate({ ...browserAccess,
    automation: () => config.browser.agentScreenshots ?? config.browser.agentAutomation !== false
  }, 'capture'))
  const releaseScreenshotAccess = configOwner.subscribe((saved, previous) => {
    if (saved.browser.agentScreenshots !== previous.browser.agentScreenshots) screenshots.invalidate()
  })
  const openProfileBookmark = createBrowserProfileBookmarkOpener({ browsers,
    scope: id => resolveRecoveryPreviewScope(id), prepare: id => ensureBrowser(id), authorize: browserAutomation })
  browsers.setPresentationWindowOwner((document, occurrence, surface) => 'kind' in occurrence
    ? args.workbenchWindows.windowForDocument(document) : args.workbenchWindows.presentationWindow(document, occurrence, surface))
  const nativeChrome = new NativeOverlayWindows(args.window, browsers, args.workbenchWindows)
  const releaseNativeWindowOwner = args.workbenchWindows.setNativeOwner({ requestClose: window => browsers.requestNativeWindowClose(window), windowSize: async target => {
    if (target.kind === 'surface') return null
    const graph = (await spatialState.read())?.graph
    const regions = graph?.regions.filter(region => region.tabId === target.tabId && region.kind === 'browser' &&
      (target.kind === 'tab' || region.regionId === target.regionId)) ?? []
    return regions.length === 1 && regions[0]?.browserId ? browsers.nativeWindowSize(regions[0].browserId) : null
  }, beforeClosing: async window => {
    await browsers.returnWindow(window)
    nativeChrome.releaseWindow(window)
  } })
  browsers.onNativeVisibilityChange = (_visibility, window) => nativeChrome.visibilityChanged(window)
  browsers.onNativeInput = (owner, input) => nativeChrome.forwardBrowserInput(owner, input)
  const currentMetricsWindow = (): import('@agentmux/core/control').MetricsWindow | null => {
    if (args.window.isDestroyed() || contents.isDestroyed() || contents.isLoadingMainFrame()) return null
    const generation = args.runtime.rendererGeneration(contents)
    return generation === null ? null : { windowId: args.window.id, webContentsId: contents.id, generation }
  }
  const inputSender = (event: IpcMainInvokeEvent): import('@agentmux/core/control').InputPerformanceSender => {
    let window: import('@agentmux/core/control').MetricsWindow | null = null
    try { if (event.sender === contents) window = currentMetricsWindow() } catch { /* Optional observation cannot gate input. */ }
    return { webContentsId: event.sender.id, window }
  }
  const releaseResourceObservation = args.runtime.resourceSampler.setObservationSources({
    observeRuntime: () => args.runtime.resourceUsageObservation(),
    observeDiagnostics: (signal, generation) => args.runtime.performanceDiagnostics(signal, generation),
    rendererWindow: currentMetricsWindow,
    observeRenderer: signal => observeRendererResources(controlBridge, currentMetricsWindow, signal, () => contents.isDestroyed() ? null : contents.getOSProcessId()),
    processOwners: () => ({
      rendererPids: [...contents.mainFrame.framesInSubtree
        .filter((frame) => !frame.detached && frame.osProcessId > 0)
        .map((frame) => frame.osProcessId), ...nativeChrome.resourceProcessIds()],
      browserPids: browsers.resourceProcessIds()
    }),
    mainOwners: () => ({
      ...args.runtime.resourceOwnerCounts(),
      ...browsers.resourceOwnerCounts(),
      fileWatchers: workspaceFileObserverCount()
    })
  })
  const notifier = createAgentNotifier({
    window: args.window,
    onActivate: (sessionId) => {
      // Main focuses the window; WHERE to go inside it is the renderer's call, so the id is forwarded
      // rather than resolved here — View and Region truth belongs to the renderer.
      if (args.window.isDestroyed()) return
      contents.send(AGENT_ATTENTION_ACTIVATE_CHANNEL, sessionId)
    }
  })


  const channels: string[] = []
  let acceptingControl = true
  const controlBridge = new DesktopControlIpcBridge({
    isAvailable: () => acceptingControl && !args.window.isDestroyed() && !contents.isDestroyed(),
    sendRequest: (request, ticket) => contents.send(CONTROL_REQUEST_CHANNEL, request, ticket),
    sendCancellation: (cancellation) => contents.send(CONTROL_CANCEL_CHANNEL, cancellation)
  })
  args.resourceProbeTerminalReader?.(async (regionId, signal) => {
    const result = await controlBridge.execute({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(),
      operation: 'inspect.region', target: { kind: 'region', regionId } }, signal)
    return result.operation === 'inspect.region' ? result.region.terminalView : undefined
  })
  const closeBrowserResource = async (id: string): Promise<void> => {
    // Existing native owners retire synchronously along their original Close path.
    if (browsers.recoveryPreviewScope(id)) return await browsers.close(id)
    let scope: BrowserRecoveryPreviewScope | null = null
    try {
      scope = await resolveRecoveryPreviewScope(id)
      if (!scope) console.warn('The cold Browser preview Profile is unconfirmed. The original Close still proceeds.')
    }
    catch { console.warn('The cold Browser preview scope is unconfirmed. The original Close still proceeds.') }
    try {
      // This must run after the await too: a native owner may have appeared during the cold read.
      await browsers.close(id)
    } finally {
      if (scope) {
        // Enqueue retirement now; optional cache IO must not delay the original Close ACK.
        void browserRecoveryPreviews.remove(scope).then(removed => {
          if (removed.warning) console.warn(removed.warning)
        }).catch(error => console.warn('Browser closed; its historical preview cleanup is unconfirmed:', error))
      }
    }
  }
  const workbenchClose = args.workbenchCloseOwner ?? new WorkbenchCloseOwner(workbenchUserState)
  const releaseClosePorts = workbenchClose.bindPorts(createDesktopWorkbenchClosePorts({ bridge: controlBridge, runtime: args.runtime,
    authority: () => ({ ownerId: spaceCloseDigest(workbenchUserState.path), endpoint: `unix:${desktopBusinessSocketPath()}`,
      documentGeneration: spaceCloseDigest(args.runtime.rendererGeneration(contents)) }),
    closeBrowser: closeBrowserResource }))
  const storageRecoveryExports = args.storageRecoveryExports ?? new DesktopStorageRecoveryExports(workbenchUserState.path + '.recovery-exports',
    () => [workbenchUserState.recoverySource(), args.workbenchWindows.recoverySource(), workbenchClose.recoverySource()])
  contents.on('render-process-gone', releaseRendererResources)
  contents.on('did-start-navigation', releaseNavigatedHtmlPreviews)
  const currentRendererCaptureTarget = () => {
    const window = currentMetricsWindow()
    if (!window) return null
    const pid = contents.getOSProcessId()
    const processMetric = app.getAppMetrics().find(metric => metric.pid === pid)
    return processMetric && processMetric.creationTime > 0 ? { ...window, pid, creationTime: processMetric.creationTime } : null
  }
  const allocations = new RendererAllocationSampler(contents, currentRendererCaptureTarget)
  const profiler = new RendererV8Profiler(contents, currentRendererCaptureTarget)
  const cache = new RendererCacheController(controlBridge, currentRendererCaptureTarget)
  const memory = new RendererMemoryInspector(contents, currentRendererCaptureTarget)
  const animations = new RendererAnimationInspector(contents, currentRendererCaptureTarget)
  const tracer = new RendererTimelineTracer(contents, currentRendererCaptureTarget)
  const metrics = createResourceMetricsPort({ sampler: args.runtime.resourceSampler, currentWindow: currentMetricsWindow, profiler, tracer, memory, animations, allocations, cache,
    ...(args.performanceHeap ? { heap: { owner: args.performanceHeap, dependencies: { contents, currentTarget: currentRendererCaptureTarget,
      host: () => ({ kind: 'unix-host' as const, hostId: 'local' as const, hostname: hostname(), mainPid: process.pid }) } } } : {}),
    ...(args.storage ? { storage: args.storage } : {}),
    ...(args.appMemory ? { appMemory: args.appMemory } : {}),
    ...(args.performanceScene ? { scene: { owner: args.performanceScene, currentTarget: currentRendererCaptureTarget, loaded: () => ({ mainPid: process.pid,
      package: args.loadedPackage ?? null, renderer: contents.isLoadingMainFrame() ? null : args.loadedRenderer?.() ?? null }) } } : {}) })
  const closeMetrics = () => metrics.dispose()
  contents.once('destroyed', closeMetrics)
  const acceptControl = (event: IpcMainEvent, response: DesktopControlResponse): void => {
    // The original App document owns replies. A refused reply cannot affect another
    // request or revoke the healthy bridge; request identity remains the bridge owner’s concern.
    if (!isAppDocumentSender(event, contents, args.appDocumentSources())) return
    if (!response || typeof response.requestId !== 'string') return
    controlBridge.accept(response)
  }
  const controlBrowserTask = (request: unknown) => executeBrowserTaskControl(request, {
    exportPortableTask: (id, assetId, revision, version) => browsers.exportPortableTask(id, assetId, revision, version),
    importPortableTask: (id, input) => browsers.importPortableTask(id, input),
    inspectPortableTaskImport: (id, input) => browsers.inspectPortableTaskImport(id, input),
    getTaskSource: id => browsers.getTaskSource(id),
    getTaskDraft: (id, assetId) => browsers.getTaskDraft(id, assetId),
    importTaskAsset: (id, input) => browsers.importTaskAsset(id, input),
    inspectTaskAssetCreation: (id, input) => browsers.inspectTaskAssetCreation(id, input),
    getTaskAssets: async (id: string) => { await ensureBrowser(id); return await browsers.getTaskAssets(id) },
    inspectTaskRun: (id: string, runId?: string) => browsers.inspectTaskRun(id, runId),
    runControlledTaskParallel: (id, assetId, version, input, authorize) => browsers.runControlledTaskParallel(id, assetId, version, input, authorize),
    inspectTaskParallel: (id, operationId, after, limit, continuationId) => browsers.inspectTaskParallel(id, operationId, after, limit, continuationId),
    continueControlledTaskParallelTarget: (id, operationId, targetId, input, authorize) => browsers.continueControlledTaskParallelTarget(id, operationId, targetId, input, authorize),
    stopTaskParallel: (id, operationId) => browsers.stopTaskParallel(id, operationId),
    listTaskParallel: (id, before, limit) => browsers.listTaskParallel(id, before, limit),
    saveTaskAssetDraft: (id: string, assetId: string, revision: number, content: unknown) => browsers.saveTaskAssetDraft(id, assetId, revision, content),
    publishTaskAsset: (id: string, assetId: string, revision: number) => browsers.publishTaskAsset(id, assetId, revision),
    getOperation: (id: string) => browsers.getOperation(id),
    runControlledTaskBatch: async (input: BrowserTaskBatchInput) => { await ensureBrowser(input.browserId); return await browsers.runControlledTaskBatch(input) },
    runControlledTaskAsset: async (input: BrowserTaskAssetRunInput) => { await ensureBrowser(input.browserId); return await browsers.runControlledTaskAsset(input) },
    stopTaskBatch: (id: string, batchId: string) => browsers.stopTaskBatch(id, batchId),
    stopTaskAsset: (id: string, runId: string) => browsers.stopTaskAsset(id, runId)
  }, browserAutomation)
  const observeFocus = createFocusObservation({
    renderer: () => contents.isLoadingMainFrame() ? null : args.loadedRenderer?.() ?? null,
    generation: () => args.runtime.rendererGeneration(contents),
    execute: (request, signal) => controlBridge.execute(request, signal)
  })
  const readRetainedStepResult = async (operationId: string, sequence: number, options?: BrowserResultReadOptions) => {
    const operation = await browserOperationJournal.get(operationId)
    return operation && externalBrowsers.has(operation.browserId)
      ? await externalBrowsers.readStepResult(operationId, sequence, options)
      : await browsers.readStepResult(operationId, sequence, options)
  }
  async function readBrowserTargets(workspaceId?: string): Promise<import('@agentmux/core').AgentMuxBrowserTargetsResult> {
    if (workspaceId !== undefined) workspace(config, workspaceId)
    let identities: Map<number, number> | null = null
    try { identities = new Map(app.getAppMetrics().map(process => [process.pid, process.creationTime])) } catch { /* Process ownership remains unknown; catalog membership is separate. */ }
    if (externalBridge.membershipCoverage === 'partial') await externalBridge.refreshMembership()
    const live = [...browsers.resourceTargets(identities), ...externalBridge.list()]
    const warnings: string[] = []
    if (externalBridge.warning) warnings.push(externalBridge.warning)
    if (externalBridge.membershipCoverage === 'partial') warnings.push('Shared Browser membership is unconfirmed. Previously observed entries remain; retry discovery.')
    let coverage: import('@agentmux/core').AgentMuxBrowserTargetsResult['coverage'] = 'partial'
    let cold: import('@agentmux/core').AgentMuxBrowserTarget[] = []
    let graph: import('@agentmux/core/spatial-graph').AgentMuxSpatialGraph | null = null
    try {
      const saved = await spatialState.read()
      if (saved) {
        graph = saved.graph
        cold = coldBrowserTargets(graph, live, profileId => browsers.profileLabel(profileId))
          .map(target => ({ ...target, resource: { state: 'cold', locations: [], processes: [] } }))
        coverage = externalBridge.membershipCoverage
      } else warnings.push('Saved Browser ownership is unconfirmed. Existing live targets remain usable; retry discovery.')
    }
    catch { warnings.push('Saved Browser discovery is unconfirmed. Existing live targets remain usable; retry discovery.') }
    const targets = browserResourceLocations([...live, ...cold], graph).filter(row => workspaceId === undefined || row.workspaceId === workspaceId)
    return { targets, coverage, ...(warnings.length ? { warning: warnings.join(' ') } : {}) }
  }
  async function stopBrowserOperation(operationId: string) {
    return await externalBrowsers.stopOperationById(operationId) ?? await browsers.stopOperationById(operationId)
  }
  const executeControlOwner = async (
    request: AgentMuxControlRequest, signal?: AbortSignal, authorizePageFocus?: () => Promise<void>
  ): Promise<AgentMuxControlResult> => {
    if (request.operation === 'browser.targets') return { operation: request.operation, ...await readBrowserTargets(request.workspaceId) }
    if (request.operation === 'browser.history') return projectBrowserControlResult({ operation: request.operation,
      ...await browsers.readOperationHistory(request.browserId) })
    if (request.operation === 'browser.stop') return projectBrowserControlResult({ operation: request.operation,
      runOperation: await stopBrowserOperation(request.operationId) })
    if (request.operation === 'browser.operation') return projectBrowserControlResult({ operation: request.operation,
      ...(request.resultRead
        ? await readBrowserOperationResult(request.operationId, request.resultRead, { getOperation: id => browsers.getOperation(id), readStepResult: readRetainedStepResult })
        : { runOperation: await browsers.getOperation(request.operationId) }) })
    if (request.operation === 'browser.release') return { operation: request.operation,
      receipt: await browsers.release(request.browserId, request.navigationId) }
    if (request.operation === 'browser.task.parallel-continue' || request.operation === 'browser.task.parallel-stop' || request.operation === 'browser.task.parallel-list' || request.operation === 'browser.task.parallel' || request.operation === 'browser.task.parallel-inspect' || request.operation === 'browser.task.inspect' || request.operation === 'browser.task.export' || request.operation === 'browser.task.import' || request.operation === 'browser.task.import-inspect' || request.operation === 'browser.task.edit' || request.operation === 'browser.task.publish' || request.operation === 'browser.task.source' || request.operation === 'browser.task.draft' || request.operation === 'browser.task.create' || request.operation === 'browser.task.create-inspect') return await controlBrowserTask(request)
    if (request.operation === 'space.mote.preferences.read' || request.operation === 'space.mote.preferences.save') {
      if (request.kind === 'quick') return controlBridge.execute(request, signal)
      throw new AgentMuxError('Connection preferences belong to their original background Host. Use that Host endpoint; the Mote files and Agents are retained.', 'CONTROL_UNAVAILABLE')
    }
    if(request.operation==='space.ls' || request.operation==='space.inspect') {
      if(!request.presentation && !('requestId' in request.target)) {
        const state=await spatialState.read()
        if(state) return {operation:request.operation,catalog:spatialCatalog(state.graph,request.target)}
      }
    }
    if(request.operation==='space.bind' || request.operation==='space.unbind') {
      const state=await spatialState.read()
      if(state) {
        const next=await spatialState.bind(request.binding,request.operation==='space.unbind')
        return {operation:request.operation,requestId:request.requestId,binding:request.binding,catalog:spatialCatalog(next.graph),
          outcome:request.operation==='space.bind'?'linked':'unlinked',save:{layoutApplied:true,clientStateWritten:false,storageFlushRequested:false,diskDurability:'confirmed',reason:null},issues:[]}
      }
    }

    if (request.operation === 'focus.ls' || request.operation === 'focus.read' || request.operation === 'focus.agents') return await observeFocus(request, signal)
    if (request.operation === 'inspect.notifications') return await inspectNotifications(request, {
      renderer: () => contents.isLoadingMainFrame() ? null : args.loadedRenderer?.() ?? null,
      generation: () => args.runtime.rendererGeneration(contents),
      execute: input => controlBridge.execute(input, signal)
    })
    if (request.operation === 'inspect.mote-context') return await inspectMoteContext(request, {
      renderer: () => contents.isLoadingMainFrame() ? null : args.loadedRenderer?.() ?? null,
      generation: () => args.runtime.rendererGeneration(contents),
      execute: input => controlBridge.execute(input)
    })
    if (request.operation === 'inspect.client') return await inspectDesktopClient(request, {
      pid: process.pid, package: args.loadedPackage ?? null,
      browserRestoreOwner: browsers.browserRestoreOwner.bind(browsers),
      renderer: () => contents.isLoadingMainFrame() ? null : args.loadedRenderer?.() ?? null,
      generation: () => args.runtime.rendererGeneration(contents),
      storage: async () => ({ ...await observeWorkbenchUserState(workbenchUserState),
        spatialRevision: (await spatialState.readForLayout().catch(() => null))?.revision ?? null }),
      runtimes: () => args.runtime.connectedRuntimeIdentities(), execute: (input) => controlBridge.execute(input)
    })
    if (request.operation === 'settings.browser.default.inspect' || request.operation === 'settings.browser.default.open-settings') return executeBrowserDefaultControl(request)
    if (request.operation === 'diagnostics.crash-log.get' || request.operation === 'diagnostics.crash-log.reveal') return await executeCrashLogControl(request)
    if (request.operation === 'settings.get' || request.operation === 'settings.set') {
      return executeSettingsControl(request, configOwner, notesStorageOwner,
        key => confirmPageDefault(args.workbenchWindows, key, signal))
    }
    if (request.operation === 'settings.workspaces.migrate') return { operation: request.operation, ...await migrateProjects(request.input) }
    if (request.operation === 'settings.workspaces.add') return await executeSettingsWorkspaceAddControl(request, configOwner, id => args.runtime.executionHost(id))
    if (request.operation === 'settings.hosts.install-check' || request.operation === 'settings.hosts.install' || request.operation === 'settings.hosts.install-inspect' || request.operation === 'settings.hosts.list' || request.operation === 'settings.hosts.create' || request.operation === 'settings.hosts.configure' || request.operation === 'settings.hosts.delete' || request.operation === 'settings.hosts.update' || request.operation === 'settings.hosts.test' || request.operation === 'settings.hosts.upgrade-check' || request.operation === 'settings.hosts.upgrade' || request.operation === 'settings.hosts.upgrade-inspect' || request.operation === 'settings.hosts.upgrade-reconnect') return await executeSettingsHostsControl(request, configOwner, args.runtime, hostUpgrades, hostInstalls)
    if (request.operation === 'settings.executors.refresh') return await executeSettingsExecutorRefreshControl(request, configOwner, runtimeIncidents ?? args.runtime)
    if (request.operation === 'settings.browser.links.list' || request.operation === 'settings.browser.links.forget') {
      return await executeSettingsBrowserControl(request, configOwner)
    }
    if (isSettingsPreferenceMethod(request.operation)) return executeSettingsPreferencesControl(request as import('@agentmux/core').SettingsPreferenceRequest, configOwner)
    if (request.operation === 'browser.agent-workspace.prepare') return { operation: request.operation, ...await prepareBrowserAgentWorkspace(request, {
      config: configOwner, browser: id => browsers.agentWorkspaceSource(id), profileLabel: id => browsers.profileLabel(id),
      host: id => args.runtime.executionHost(id), home: async id => {
        if (args.runtime.executionHost(id).kind === 'local') return app.getPath('home')
        const original = args.runtime.rpcClients().find(item => item.hostId === id)
        if (!original) throw new Error('The original execution Host is unavailable. No local home was substituted.')
        return (await original.client.hostEnvironment()).homeDirectory
      }
    }) }
    if (isBrowserProfileControlRequest(request)) return await executeBrowserProfileControl(request,
      { profiles: browserProfiles, usage: profileUsage, network: profileNetworkControl, openBookmark: openProfileBookmark }, nameChangeRequests.getStore()?.context.actor, { ...(nameChangeRequests.getStore()?.context.location.hostId ? { hostId: nameChangeRequests.getStore()!.context.location.hostId! } : {}) })
    if (request.operation === 'settings.resource.list' || request.operation === 'settings.resource.get' ||
        request.operation === 'settings.resource.add' || request.operation === 'settings.resource.update' ||
        request.operation === 'settings.resource.remove') return await executeSettingsResourcesControl(request, configOwner)
    const result = projectBrowserControlResult(await controlBridge.execute(request, signal, authorizePageFocus))
    if (request.operation === 'focus' && request.inputPolicy === 'target' && result.operation === 'focus' && result.presentation.state === 'window' && result.presentation.windowId && result.presentation.documentGeneration) {
      try {
        if (!args.workbenchWindows.focusDocument({ windowId: result.presentation.windowId, documentGeneration: result.presentation.documentGeneration })) {
          result.partial = true; result.input.outcome = 'unconfirmed'
          result.issues.push({ step: 'input', code: 'NATIVE_WINDOW_FOCUS_UNCONFIRMED', message: 'Native focus has not been confirmed for the recorded workface window.', recovery: 'Keep using the original content; focus its recorded native window directly.' })
        }
      } catch (error) { result.partial = true; result.input.outcome = 'unconfirmed'; result.issues.push({ step: 'input', code: 'NATIVE_WINDOW_CHANGED', message: String(error), recovery: 'Inspect the original workface window before another explicit focus.' }) }
    }
    return result
  }
  const executeControl = (request: AgentMuxControlRequest, context?: AgentMuxNameContext, signal?: AbortSignal, authorizePageFocus?: () => Promise<void>): Promise<AgentMuxControlResult> =>
    nameChangeRequests.run({ context: context ?? unknownNameContext(request.operation), operationId: request.requestId },
      () => executeControlOwner(request, signal, authorizePageFocus))
  ipcMain.on(CONTROL_RESPONSE_CHANNEL, acceptControl)
  const handle = <TArgs extends unknown[], TResult>(
    channel: string,
    listener: (...values: TArgs) => Promise<TResult> | TResult
  ): void => {
    channels.push(channel)
    ipcMain.handle(channel, (event, ...values: TArgs) => {
      assertAppDocumentSender(event, contents, args.appDocumentSources())
      return nameChangeRequests.run({
        context: desktopNameContext(channel, event.sender, contents, args.window.id), operationId: mintObjectId()
      }, () => listener(...values))
    })
  }
  /** The same root-document admission, retaining the native event for domain-owned resources. */
  const handleWithEvent = <TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...values: TArgs) => Promise<TResult> | TResult
  ): void => {
    channels.push(channel)
    ipcMain.handle(channel, (event, ...values: TArgs) => {
      assertAppDocumentSender(event, contents, args.appDocumentSources())
      return nameChangeRequests.run({
        context: desktopNameContext(channel, event.sender, contents, args.window.id), operationId: mintObjectId()
      }, () => listener(event, ...values))
    })
  }
  handle('control:admitPageFocus', (requestId: string, ticket: string) => controlBridge.admitPageFocus(requestId, ticket))
  handleWithEvent('clientIncidents:open', event => {
    return incidentIpc?.open(event) ?? null
  })
  handleWithEvent('clientIncidents:report', (event, token: string, report: unknown) => {
    return incidentIpc?.report(event, token, report) ?? { accepted: false }
  })
  registerLoadedIdentityIpc({ handleWithEvent, ...(args.loadedAppVersion === undefined ? {} : { appVersion: args.loadedAppVersion }), package: args.loadedPackage ?? null,
    renderer: () => contents.isLoadingMainFrame() ? null : args.loadedRenderer?.() ?? null })
  registerBrowserInputContextIpc({ handle: handleWithEvent, ...browserInputContextPorts })
  // Chromium throttles hidden document timers, including those in the sandboxed preload.
  handle(TERMINAL_BATCH_CHANNEL, (delayMs: number) => {
    if (!Number.isFinite(delayMs) || delayMs <= 0) return
    return new Promise<void>(resolve => {
      setTimeout(resolve, Math.min(TERMINAL_BATCH_INTERVAL_MS, delayMs)).unref()
    })
  })

  const acceptWorkbenchWindow = (event: Electron.IpcMainEvent, response: import('../shared/workbench-windows.js').WorkbenchWindowResponse) => args.workbenchWindows.accept(event, response)
  ipcMain.on(WORKBENCH_WINDOW_RESPONSE, acceptWorkbenchWindow)
  handleWithEvent('ui:workbenchWindowsReady', event => {
    return args.workbenchWindows.rendererReady(event)
  })
  handleWithEvent('ui:workbenchWindowsCall', (event, method: import('@agentmux/core/control').AppWindowMethod, input: unknown) => {
    return callUserRpc(method, input as never)
  })

  registerDeviceManagementIpc({ handleWithEvent })

  const resolveInputHistoryScope = (target: BrowserInputHistoryTarget): BrowserInputHistoryScope => {
    let scope: BrowserInputHistoryScope
    if (target?.kind === 'browser') scope = browsers.inputHistoryScope(target.browserId, target.profileId)
    else if (target?.kind === 'workspace') scope = {
      workspaceId: workspace(config, target.workspaceId).id, profileId: browserProfiles.defaultProfileId()
    }
    else throw new Error('Browser input history requires its original Browser or Workspace.')
    workspace(config, scope.workspaceId)
    if (scope.profileId !== null) browserProfiles.resolvePartition(scope.profileId)
    return scope
  }
  const requireInputHistoryScope = (target: BrowserInputHistoryTarget, expected: BrowserInputHistoryScope): BrowserInputHistoryScope => {
    const scope = resolveInputHistoryScope(target)
    if (expected?.workspaceId !== scope.workspaceId || expected?.profileId !== scope.profileId) {
      throw new Error('The input history scope changed. Reopen this input history before deleting.')
    }
    return scope
  }

  // The original Unix transport supplies the local user principal after the
  // original trusted Renderer check; the request cannot assert human provenance.
  const callUserRpc = async <M extends import('@agentmux/core').AgentMuxRpcMethod>(method: M, input: import('@agentmux/core').AgentMuxRpcParams<M>, options?: { signal?: AbortSignal; runtimeFence?: import('@agentmux/core/mesh-network').MeshOwner }) => {
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: control.path }, ...(options?.runtimeFence ? { runtimeFence: options.runtimeFence } : {}) })
    try { return await client.call(method, input, options) }
    finally { await client.dispose() }
  }
  handleWithEvent('applications:call', async (event, method: unknown, value: unknown) => {
    return sessionInputOperationResult(async () => {
      if (!isApplicationAccessMethod(method)) throw new AgentMuxError('Unsupported application access method.', 'INVALID_APPLICATION_ACCESS')
      return callUserRpc(method, parseApplicationAccessParams(method,value))
    })
  })
  handleWithEvent('capsules:call', async (event, method: unknown, value: unknown) => {
    return sessionInputOperationResult(() => callCapsuleFromApp(args.runtime.callOriginalCore.bind(args.runtime), method, value))
  })
  handleWithEvent('capsules:page', async (event, browserId: string, method: unknown, value: unknown) =>
    sessionInputOperationResult(() => capsulePages.call(browserId, method, value)))
  handleWithEvent('capsules:reply', async (event, value: unknown) => {
    return sessionInputOperationResult(() => capsuleReplies.confirm(value))
  })
  registerAgentLearningIpc({ handle: handleWithEvent, contents, runtime: args.runtime, authority: agentLearningAuthority })
  const disposeCapsuleDocument = capsuleDocuments.register(ipcMain)
  const conversationReads = registerConversationReadIpc({ handle: handleWithEvent,
    connect: () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: control.path } }),
    connectConfigured: (hostId, signal) => args.runtime.connectConfiguredConversation(hostId, signal),
    connectSource: (source, signal) => args.runtime.connectOriginalConversation(source, signal) })
  handle('config:configureChannelHeader', (input: import('@agentmux/core').ChannelHeaderConfigure) => sessionInputOperationResult(() => configureChannelHeader(configOwner, input)))
  handle('config:configureGoalsCommonActions', (input: import('@agentmux/core').CommonActionsConfigure) => sessionInputOperationResult(() => configureGoalsCommonActions(configOwner, input)))
  handle('config:get', () => config)
  // A conflict crosses IPC with its code; the Renderer offers recovery from that fact, never from wording.
  handle('config:save', (next: AppConfig, expected: AppConfig) => sessionInputOperationResult(() => configOwner.edit(expected, next)))
  const sourceFileReads = registerSourceFilesIpc({ handle: handleWithEvent, runtime: args.runtime })
  const spaceMountReads = registerSpaceMountIpc({ handle: handleWithEvent, runtime: args.runtime, config: () => configOwner.current })
  const meshReads = registerMeshNetworkIpc({ handle: handleWithEvent, call: callUserRpc, ...(args.meshIdentity ? { separate: args.meshIdentity.call } : {}) })
  handleWithEvent('mesh:openDevice', (event, target: unknown) => {
    const frame = event.senderFrame
    return openRemoteViewForDevices(args.runtime, target, undefined, link => {
      if (frame && isAppDocumentSender(event, contents, args.appDocumentSources())) frame.send('mesh:deviceConnected', link)
    })
  })
  handleWithEvent('mesh:resolveDeviceLink', (_event, url: string) => resolvePinnedMeshDeviceLink(url))
  const nodePublishingReads = registerNodePublishingIpc({ handle: handleWithEvent, deviceLocation: readMeshDeviceLocation, readDevice: readMeshDeviceNode, call: callUserRpc, owner: (target, method, params, context) => {
    if (!target.separateMeshIdentity) return args.runtime.callNodeOwner(target, method, params, context)
    if (!args.meshIdentity) throw new Error('The separate local Mesh identity is unavailable.')
    return args.meshIdentity.node(target.expectedRuntimeId, method, params, context)
  } })
  let lastLocalRouteRead: { observedAt: number; state: 'read' | 'unavailable'; codes?: string[] } | null = null
  const hostRouteReads = registerHostRoutesIpc({ handle: handleWithEvent, call: async (target, method, params, signal) => {
    const localEdges = method === 'route.edges' && target.hostId === 'local' && !target.via
    try {
      const result = await args.runtime.callHostRoute(target, method, params, signal)
      if (localEdges && !signal.aborted) lastLocalRouteRead = { state: 'read', observedAt: Date.now() }
      return result
    } catch (error) {
      if (localEdges && !signal.aborted) lastLocalRouteRead = { ...localDiagnosticFailure(error), observedAt: Date.now() }
      throw error
    }
  } })
  const localMeshReport = (signal?: AbortSignal) => readMeshLocalDiagnostics({
    profile: app.getPath('userData'), storePath: desktopAgentSessionStorePath(), build: args.loadedPackage ?? null,
    appVersion: args.loadedAppVersion ?? null, rendererId: args.loadedRenderer?.()?.id ?? null,
    lastRecoveryCheck: args.runtimeIdentityRecovery?.lastCheck() ?? null, lastLocalRouteRead,
    savedDevices: () => workbenchUserState.meshDiagnosticSettings()
  }, signal)
  handle('ui:readCliCatalog', readCliCatalog)
  handle('ui:readCliHelp', readCliHelp)
  handleWithEvent('ui:readMeshLocalDiagnostics', () => localMeshReport())
  const hostRuntimeReads = registerHostRuntimeObservationIpc({ handle: handleWithEvent,
    call: callUserRpc })
  handleWithEvent('hosts:configureTailcat', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'settings.hosts.tailcat.configure'>) =>
    sessionInputOperationResult(() => callUserRpc('settings.hosts.tailcat.configure', input)))
  handleWithEvent('hosts:prepareTailcatKey', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'settings.hosts.tailcat-key'>) =>
    sessionInputOperationResult(() => callUserRpc('settings.hosts.tailcat-key', input)))
  handle('hosts:check', async (input: HostConfig) => await checkSettingsHost(input, args.runtime))
  const creationTrustPorts = { savedHost: (id: string) => config.hosts.find(host => host.id === id), call: callUserRpc }
  handleWithEvent('hosts:creationTrust', async (event, input: HostConfig) => {
    return readHostCreationTrust(input, creationTrustPorts)
  })
  handleWithEvent('hosts:trustCreationSource', async (event, input: HostConfig, expected: import('../shared/contracts.js').HostCreationTrustSnapshot) => {
    return approveHostCreationTrust(input, expected, creationTrustPorts)
  })
  handleWithEvent('hosts:messageTrust', async (event, input: HostConfig) => {
    return readHostMessageTrust(input, creationTrustPorts)
  })
  handleWithEvent('hosts:trustMessageSource', async (event, input: HostConfig, expected: import('../shared/contracts.js').HostMessageTrustSnapshot,
    direction: import('../shared/contracts.js').HostMessageTrustDirection, disabled?: boolean) => {
    return approveHostMessageTrust(input, expected, direction, creationTrustPorts, disabled)
  })
  handle('hosts:installCheck', async (input: HostConfig) => await hostInstalls.check(input))
  handle('hosts:install', async (input: HostConfig, expected: RemoteCoreInstallExpected, operationId: string) => await hostInstalls.install(input, expected, operationId))
  handle('hosts:installInspect', async (input: HostConfig, operationId: string) => await hostInstalls.inspect(input, operationId))
  handle('hosts:upgradeCheck', async (input: HostConfig) => await hostUpgrades.check(input))
  handle('hosts:upgrade', async (input: HostConfig, expected: RemoteCoreUpgradeExpected, operationId: string) => await hostUpgrades.upgrade(input, expected, operationId))
  handle('hosts:upgradeInspect', async (input: HostConfig, operationId: string) => await hostUpgrades.inspect(input, operationId))
  handle('hosts:upgradeReconnect', async (input: HostConfig, operationId: string) => await hostUpgrades.reconnect(input, operationId))
  // The renderer is sandboxed and cannot open a native dialog, so choosing files to reference is a
  // main-process capability. It returns paths only — reading the file is the Agent's own job.
  handleWithEvent('ui:exportTheme', async (event, document: unknown, scope?: import('../shared/workbench-windows.js').WorkbenchWindowDocument) => {
    const parent = args.workbenchWindows.windowForDocument(scope)
    return await exportThemeFile(document, {
      chooseFile: async filename => {
        const selection = await dialog.showSaveDialog(parent, { defaultPath: filename,
          filters: [{ name: 'AgentMux theme', extensions: ['json'] }] })
        return selection.canceled || !selection.filePath ? null : selection.filePath
      },
      writeFile: writeThemeFile
    })
  })
  handleWithEvent('ui:chooseFiles', async (event, input: { defaultPath?: string } | undefined, scope?: import('../shared/workbench-windows.js').WorkbenchWindowDocument) => {
    const selection = await dialog.showOpenDialog(args.workbenchWindows.windowForDocument(scope), {
      properties: ['openFile', 'multiSelections'],
      ...(input?.defaultPath ? { defaultPath: input.defaultPath } : {})
    })
    if (selection.canceled || selection.filePaths.length === 0) return null
    return selection.filePaths
  })
  handleWithEvent('ui:chooseDirectory', async (event, input: { defaultPath?: string } | undefined, scope?: import('../shared/workbench-windows.js').WorkbenchWindowDocument) => {
    const selection = await dialog.showOpenDialog(args.workbenchWindows.windowForDocument(scope), {
      properties: ['openDirectory'],
      ...(input?.defaultPath ? { defaultPath: resolveToolkitWorkspacePath(input.defaultPath, app.getPath('home')) } : {})
    })
    return selection.canceled ? null : selection.filePaths[0] ?? null
  })
  handle('workspaces:appearance', async (id: string) => {
    const item = workspace(config, id)
    return item.hostId === 'local' ? await projectAppearance(item.repoPath ?? item.path, bytes => nativeImage.createFromBuffer(bytes), app.getPath('home')) : { kind: item.repoPath ? 'repository' : 'directory', icon: null }
  })
  handleWithEvent('workspaces:chooseLocalFolder', async (event, scope?: import('../shared/workbench-windows.js').WorkbenchWindowDocument) => {
    const selection = await dialog.showOpenDialog(args.workbenchWindows.windowForDocument(scope), { properties: ['openDirectory'] })
    const path = selection.filePaths[0]
    if (selection.canceled || !path) return null
    return (await registerWorkspace({ hostId: 'local', path }, configOwner, id => args.runtime.executionHost(id))).workspace
  })
  // 重绑一个本地文件夹 Workspace。编排在 `workspace-rebind` 里，所以测试够得着：这个 handler
  // 只剩一个转发表达式，没有可以插早退的语句位置。文本守卫看不见这里的早退——插一句
  // `return null`，重绑对用户永久失效而 2 条断言全绿（见 rebindLocalFolder 的注释）。
  handleWithEvent('workspaces:rebindLocalFolder', async (event, workspaceId: string, scope?: import('../shared/workbench-windows.js').WorkbenchWindowDocument) => {
    const result = await rebindLocalFolder(workspaceId, config, {
      chooseDirectory: async (defaultPath) =>
        await dialog.showOpenDialog(args.workbenchWindows.windowForDocument(scope), { properties: ['openDirectory'], defaultPath }),
      save: async (next, expected) => await configOwner.edit(expected, next)
    })
    return result.workspace
  })
  handle('workspaces:checkLocalFolder', (workspaceId: string) => checkLocalFolder(workspaceId, configOwner))
  handle('workspaces:projectBackups', async (input: import('../shared/project-backup.js').ProjectBackupQuery) => {
    const verify = () => configOwner.inspect(config => {
      if (!config.hosts.some(h => h.kind === 'ssh' && h.id === input.hostId && h.runtimeId && h.runtimeId === input.runtimeId)) {
        throw new Error('The saved device changed. Select it again.')
      }
    })
    await verify()
    const result = await readProjectBackups(join(app.getPath('userData'), 'project-backups'), input.digest)
    await verify()
    return result
  })
  handle('workspaces:migrateProjects', async (input: import('../shared/project-migration.js').ProjectMigrationRequest) => migrateProjects(input))
  handle('workspaces:add', async (input: CreateWorkspaceInput) =>
    (await registerWorkspace(input, configOwner, id => args.runtime.executionHost(id))).workspace)
  handle('workspaces:addFromFile', async (location: FileActionLocation, input: CreateWorkspaceInput) => {
    if (location.kind === 'workspace') {
      const owner = workspace(config, location.workspaceId)
      const scope = owner.hostId === 'local' ? await localFileScope(owner, location.path) : null
      const path = scope ? localPathWithin(scope.root, scope.requested) : scratchWorkspaceFilePath(owner, [], location.path)
      if (owner.hostId !== input.hostId || path !== input.path)
        throw new Error('The selected folder moved. Refresh its Files view before opening the project.')
      return (await registerWorkspace(input, configOwner, id => args.runtime.executionHost(id))).workspace
    }
    const { source } = location
    if (input.hostId !== sourceFileNativeHost(source))
      throw new Error('The selected project cannot be opened through this Host connection.')
    const host = args.runtime.executionHost(input.hostId), carrier = args.runtime.executionHost(source.target.hostId)
    const resource = await originalNativeFileResource(source, (target, method, query) => args.runtime.sourceFilesCall(target, method, query), 'directory')
    const local = input.hostId === 'local' ? await localFileScope({ id: resource.workspaceId, hostId: resource.hostId, path: resource.workspacePath }, resource.path) : null
    const path = local ? localPathWithin(local.root, local.requested) : posix.join(resource.zonePath, source.query.path)
    if (input.path !== path) throw new Error('The original Source directory moved. Refresh its folder before opening the project.')
    return (await registerWorkspace(input, configOwner, id => {
      if (args.runtime.executionHost(id) !== host || args.runtime.executionHost(source.target.hostId) !== carrier)
        throw new Error('The original Source connection changed before project registration.')
      return host
    })).workspace
  })
  handle('workspaces:listBranches', async (workspaceId: string) => await worktrees.list(workspaceId, config))
  handle('workspaces:openBranch', async (workspaceId: string, branch: string, expected: WorkspaceBranchTarget) => {
    return worktrees.openBranch(workspaceId, branch, config, expected)
  })
  handle('workspaces:createWorktreeForBranch', async (input: CreateWorktreeForBranchInput) => {
    const selection = await worktrees.createForBranch(input, config)
    return selection
  })
  handle('workspaces:createZoneResource', input => createSpaceZoneResource(input as SpaceZoneResourceInput, {
    host: id => args.runtime.executionHost(id),
    config: () => config,
    topics: async () => {
      const scratch = config.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
      return scratch ? await args.scratchTopics.list(scratch) : []
    },
    worktrees,
    register: fields => registerWorkspace(fields, configOwner, id => args.runtime.executionHost(id))
  }))
  // 单条删除。与批量收尾（keepOneOfFanOut）共用同一个 teardown primitive，所以脏树保护在这条路上
  // 一样在场：`removeWorktree` 只在 git 确认后才撤记录。
  //
  // 关键取舍：拒绝在这里**不当异常往上抛**，而是作为 `retained` 正常返回。保护的全部意义就是让
  // 「这里还有活儿」这句话传到用户眼前，而 IPC 上的异常只剩一句被压平的字符串，调用方分不出
  //「git 挂了」和「有未提交改动，你要不要先看看」。两者要走的下一步完全不同。
  // 删之前先问一句：这条分支上有没有只存在于它自己身上的提交。
  //
  // 单独一个通道而不是塞进 removeWorktree 的返回值里——那时候已经删完了，话说晚了。这一问必须在
  // 确认框弹出**之前**答完，用户才有机会据此改主意。
  //
  // 永不抛：答不出来是一个正常答案（文案里如实说「没查出来」）。为了一句提示而挡住删除，属于
  // AGENTS.md《健康能力与未知状态》——我们自己这段流程降级了，而用户的能力不该因此被收走。
  handle('workspaces:worktreeRemovalNotice', async (workspaceId: string): Promise<WorktreeRemovalNotice> => ({
    note: await worktrees.orphanCommitNote(workspaceId, config)
  }))
  handle('workspaces:removeWorktree', async (input: RemoveWorktreeInput): Promise<RemoveWorktreeOutcome> => {
    return await worktreeCloseout.close(input, mintObjectId())
  })
  // One fan-out. The orchestration lives in `fanout-request` so it is reachable from a test: this
  // handler is one forwarding expression with no statement position to disable. Text guards on this
  // file could not see an early return here — the whole fan-out returned `rejected` forever while
  // five assertions stayed green (see runFanOutRequest's comment for the measurement).
  handle('workspaces:runFanOut', async (input: RunFanOutInput): Promise<RunFanOutResult> =>
    await runFanOutRequest(input, {
      config: () => config,
      listBranches: async (workspaceId, current) => await worktrees.list(workspaceId, current),
      lanes: (source) => ({
        createWorktree: async (createInput, current) => {
          const selection = await worktrees.createForBranch(createInput, current)
          return { config: selection.config, workspace: selection.workspace }
        },
        launchAgent: async (launchInput, current) => {
          const launched = await args.runtime.launchAgent({
            executorId: launchInput.executorId,
            // 源仓库的 host——lane 的 worktree 就在同一台机器上。`source` 由 runFanOutRequest
            // 解析并交下来，这里不再自己查一遍：同一个概念查两次就会有两套失败文案。
            hostId: source.hostId,
            workspacePath: launchInput.workspacePath,
            prompt: launchInput.prompt,
            agentSessionId: mintAgentSessionId(),
            createOperationId: mintObjectId()
          }, current)
          return { sessionId: launched.created.agentSessionId }
        },
        removeWorktree: async (removeInput, current) => await worktrees.removeWorktree(removeInput, current)
      })
    })
  )
  // Closing a bake-off: keep the chosen lane, tear the rest down through the same teardown primitive.
  // The dirty-tree protection is not bypassed here — a lane holding uncommitted work comes back as
  // `retained` and stays on disk, because "it lost" is not a reason to discard someone's work.
  handle('workspaces:keepOneOfFanOut', async (input: KeepOneOfFanOutInput): Promise<KeepOneOfFanOutOutcome> => {
    return await worktreeCloseout.keepOne(input)
  })
  handle('git:commitDetails', async (workspaceId: string, input: import('../shared/git-contracts').GitCommitDetailsInput) =>
    await git.commitDetails(workspaceId, input, config))
  handle('git:commitDiff', async (workspaceId: string, descriptor: import('../shared/git-contracts').GitCommitDiffDescriptor) =>
    await git.commitDiff(workspaceId, descriptor, config))
  handle('git:projectIdentity', async (workspaceId: string) => await git.projectIdentity(workspaceId, config))
  handle('git:lines', async (input: import('../shared/git-contracts').GitLinesTarget) => await publicGit.call('git.lines', input))
  handle('git:review', async (input: import('../shared/git-contracts').GitReviewTarget) => await publicGit.call('git.review', input))
  handle('git:worktrees', async (input: import('../shared/git-contracts').GitWorktreesTarget) => await publicGit.call('git.worktrees', input))
  handle('git:history', async (workspaceId: string, input: import('../shared/git-contracts').GitHistoryInput) =>
    await git.history(workspaceId, input, config))
  handle('git:compareBranches', async (workspaceId: string, input: GitBranchCompareInput) =>
    await git.compareBranches(workspaceId, input, config))
  handle('git:branchDiff', async (workspaceId: string, descriptor: GitBranchDiffDescriptor) =>
    await git.branchDiff(workspaceId, descriptor, config))
  handle('git:status', async (workspaceId: string) => await git.status(workspaceId, config))
  handle('git:stage', async (workspaceId: string, path: string) => {
    await git.stage(workspaceId, path, config)
  })
  handle('git:commit', async (workspaceId: string, message: string) => {
    await git.commit(workspaceId, message, config)
  })
  // `workspacePath`, not `path`: `diff` is the one git verb whose coordinate is workspace-relative
  // (see the `git` surface doc in contracts.ts). Its neighbours here take repo-root-relative paths.
  handle(
    'git:diff',
    async (workspaceId: string, workspacePath: string) =>
      await git.diff(workspaceId, workspacePath, config)
  )
  handle('git:unstage', async (workspaceId: string, path: string) => {
    await git.unstage(workspaceId, path, config)
  })
  handle('git:prepareDiscard', async (workspaceId: string, target: GitDiscardTarget) =>
    await git.prepareDiscard(workspaceId, target, config))
  handle('git:discard', async (workspaceId: string, review: GitDiscardReview) =>
    await git.discard(workspaceId, review, config))
  handle('git:push', async (workspaceId: string, options?: GitPushOptions) => await git.push(workspaceId, config, options))
  handle('git:pull', async (workspaceId: string, options?: { strategy?: GitPullStrategy }) =>
    await git.pull(workspaceId, config, options)
  )
  handle('git:fetch', async (workspaceId: string, options?: GitRemoteOptions) => await git.fetch(workspaceId, config, options))
  handle('git:aheadBehind', async (workspaceId: string) => await git.aheadBehind(workspaceId, config))
  handle('gh:prReadiness', async (workspaceId: string) => await gh.prReadiness(workspaceId, config))
  handle('gh:createPullRequest', async (workspaceId: string, input: CreatePullRequestInput) =>
    await gh.createPullRequest(workspaceId, input, config))
  handle('files:readDirectory', async (workspaceId: string, path: string) =>
    await files.readDirectory(workspace(config, workspaceId), path)
  )
  handle('files:list', async (workspaceId: string, path?: string, limit?: number) =>
    await files.listFiles(workspace(config, workspaceId), path, limit)
  )
  const conversationLandmarks = new ConversationLandmarkStore()
  handleWithEvent('conversationLandmarks:list', (event, input: import('@agentmux/core/conversation').ConversationLandmarkQuery) => sessionObservationResult(async () => {
    return conversationLandmarks.list(input)
  }))
  handleWithEvent('conversationLandmarks:apply', (event, input: import('@agentmux/core/conversation').ConversationLandmarkWrite) => sessionObservationResult(async () => {
    return conversationLandmarks.apply(input, { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') })
  }))
  const titleWorkspace = (resource: import('@agentmux/core').NoteResource) => {
    const current = config.workspaces.find(item => item.id === resource.workspaceId)
    return current?.hostId === resource.hostId && current.path === resource.workspacePath ? { ...current } : undefined
  }
  const notebookStore: AgentMuxNotebookStore = new AgentMuxNotebookStore(undefined, notesStorageOwner.storage, {
    observeCopy: (...args) => notebookCopy.observe(...args),
    copyNote: (...args) => notebookCopy.apply(...args),
    verifyExternalRelocation: (snapshot, change, phase) => notebookObservation.owner.verifyExternalRelocation(snapshot, change, phase),
    title: {
    inspect: operationId => noteTitleWriter.inspect(operationId),
    write: intent => {
      const original = titleWorkspace(intent.resource)
      return original ? noteTitleWriter.write(original, intent) : Promise.resolve({ status: 'unavailable' as const, operationId: intent.operationId, reason: 'The exact original Host/Workspace is unavailable; no title write was issued.' })
    },
    current: async (noteId, resource) => {
      const original = titleWorkspace(resource)
      if (!original) return { status: 'unknown' as const, noteId, resource, reason: 'The exact original Host/Workspace mapping is unavailable.' }
      const observed = await noteTitleWriter.current(original, noteId, resource)
      return titleWorkspace(resource) ? observed : { status: 'unknown' as const, noteId, resource, reason: 'The original Host/Workspace mapping changed during this title read.' }
    }
  } })
  const noteTitleWriter: NoteTitleFileWriter = new NoteTitleFileWriter(files, notebookStore)
  const notebookObservation = createNotebookObservationServices(notebookStore, { files, workspace: id => config.workspaces.find(item => item.id === id),
    recoveryRoots: libraryId => selectedNoteRecoveryRoots(libraryId, config.notes?.recoveryRoots)
  }, () => notesStorageReady)
  const copyFiles = recallCopyFiles(args.runtime, id => config.hosts.find(host => host.id === id), files)
  const notebookCopy: NotebookCopyOwner<WorkspaceRecord> = new NotebookCopyOwner({
    workspace: id => config.workspaces.find(item => item.id === id), observation: notebookObservation.owner, metadata: notebookStore,
    files: { read: copyFiles.read, write: (owner, input, context) => notesStorageOwner.write(owner, input, actual => copyFiles.write(actual, input, context)) }
  })
  const noteFileWriter = new NoteFileWriter(files, { state: async () => { await notesStorageReady; return notebookStore.read() }, readLibrary: async () => { await notesStorageReady; return notebookStore.readLibrary() }, owner: notebookObservation.owner }, notebookStore)
  let noteSharedBlocks: NoteSharedBlockOwner
  const publicFiles = new FileReadOwner<WorkspaceRecord>({ share: { share: (input, context) => noteSharedBlocks.share(input, context), undoShare: (input, context) => noteSharedBlocks.undoShare(input, context), inspectShare: (input, context) => noteSharedBlocks.inspectShare(input, context) }, files: { writeBytes: (owner, input) => notesStorageOwner.write(owner, input, actual => files.writeBytes(actual, input)), writeSharedUndo: (owner, input, context, action, transferred) => notesStorageOwner.write(owner, input, actual => noteFileWriter.writeSharedUndo(actual, input, context, action, transferred)), createShared: (owner, input, context, source) => notesStorageOwner.write(owner, input, actual => noteFileWriter.createShared(actual, input, context, source)), read: noteFileWriter.read.bind(noteFileWriter), listFiles: files.listFiles.bind(files), readDirectory: files.readDirectory.bind(files), history: noteFileWriter.history.bind(noteFileWriter), restore: (owner, input, context) => notesStorageOwner.write(owner, input, actual => noteFileWriter.restore(actual, input, context)), undo: (owner, input, context) => notesStorageOwner.write(owner, input, actual => noteFileWriter.undo(actual, input, context)), write: (owner, input, context) => notesStorageOwner.write(owner, input, actual => noteFileWriter.write(actual, input, context)) }, topicForDirectory: (workspace, directory) => args.scratchTopics.readForDirectory(workspace, directory), workspace: id => config.workspaces.find(item => item.id === id),
    retiredZone: async id => (await spatialState.read())?.graph.resources['zone:' + id],
    catalog: async () => { const state = await spatialState.read(); return state ? spatialCatalog(state.graph) : null } })
  const sharedFileDeletion = new NoteSharedFileDeleteOwner(files, notebookStore)
  const sharedUndo = new NoteSharedUndoOwner({ metadataPaths: () => notebookStore.metadataAuthorityPaths, files, workspaces: async () => ({ workspaces: config.workspaces, complete: true }), target: publicFiles.targetForNote.bind(publicFiles), read: publicFiles.read.bind(publicFiles), write: publicFiles.write.bind(publicFiles), writeInverse: publicFiles.writeSharedInverse.bind(publicFiles), history: notebookStore.readHistory.bind(notebookStore), operation: notebookStore.readHistoryOperation.bind(notebookStore), lease: notebookStore.runWithWriteLease.bind(notebookStore), delete: async (resource, input, context) => { const owner = titleWorkspace(resource); return owner ? notesStorageOwner.write(owner, input, actual => sharedFileDeletion.delete(actual, input, context)) : { status: 'unknown', code: 'NOTE_RESOURCE_CHANGED', message: 'The exact original shared deletion resource changed.' } } })
  noteSharedBlocks = new NoteSharedBlockOwner({ undo: sharedUndo, files: { read: publicFiles.read.bind(publicFiles), write: publicFiles.write.bind(publicFiles), createShared: publicFiles.createShared.bind(publicFiles), writeInverse: publicFiles.writeSharedInverse.bind(publicFiles) }, historyOperation: notebookStore.readHistoryOperation.bind(notebookStore), withWriteLease: notebookStore.runWithWriteLease.bind(notebookStore) })
  handleWithEvent('files:shareUndoPublic', async (event, input: import('@agentmux/core').FileShareUndoParams) => {
    const params = parseFileShareUndoParams(input)
    return parseFileShareUndoResult(await publicFiles.undoShare(params, { actor: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'local') } }), params)
  })
  handleWithEvent('files:sharePublic', async (event, input: import('@agentmux/core').FileShareParams) => {
    const params = parseFileShareParams(input)
    return parseFileShareResult(await publicFiles.share(params, { actor: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'local') } }), params)
  })
  handleWithEvent('files:inspectSharePublic', async (event, input: import('@agentmux/core').FileShareInspectParams) => {
    const params = parseFileShareInspectParams(input)
    return parseFileShareInspectResult(await publicFiles.inspectShare(params, { actor: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'local') } }), params)
  })
  handleWithEvent('files:importPublic', async (event, input: import('@agentmux/core/files').FileImportParams) => { return publicFiles.import(input) })
  handleWithEvent('files:writePublic', async (_event, input: import('@agentmux/core/files').FileWriteParams) => publicFiles.write(input, { actor: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'local') } }))
  handleWithEvent('files:createPublic', async (event, input: import('@agentmux/core').FileCreateParams) => { return publicFiles.create(input, { actor: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'local') } }) })
  handleWithEvent('files:readPublic', async (event, input: import('@agentmux/core').FileReadParams) => {
    return await publicFiles.read(input)
  })
  handle('files:listPublic', async (input: unknown) => {
    const params = parseFileListParams(input)
    return parseFileListResult(await publicFiles.list(params), params)
  })
  handleWithEvent('files:historyPublic', async (event, input: import('@agentmux/core').FileHistoryParams) => {
    const params = parseFileHistoryParams(input)
    return parseFileHistoryResult(await publicFiles.history(params), params)
  })
  handleWithEvent('files:restorePublic', async (event, input: import('@agentmux/core').FileRestoreParams) => {
    const params = parseFileRestoreParams(input)
    return parseFileRestoreResult(await publicFiles.restore(params, { actor: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'local') } }), params)
  })
  handleWithEvent('files:undoPublic', async (event, input: import('@agentmux/core').FileUndoParams) => {
    const params = parseFileUndoParams(input)
    return parseFileUndoResult(await publicFiles.undo(params, { actor: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'local') } }), params)
  })
  const fileDocuments = createWorkspaceFileOperations({
    workspace: id => config.workspaces.find(item => item.id === id),
    host: id => config.hosts.find(item => item.id === id),
    executionHost: (id, expected) => args.runtime.executionHost(id, expected),
    read: (workspace, path) => noteFileWriter.read(workspace, path),
    write: (workspace, input) => notesStorageOwner.write(workspace, input, actual => noteFileWriter.write(actual, input,
      { actor: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'local') } }))
  })
  handle('files:read', fileDocuments.read)
  handle('files:readPreview', async (workspaceId: string, path: string, options?: import('../shared/workspace-file-preview').WorkspaceFilePreviewReadOptions) =>
    await files.readPreview(workspace(config, workspaceId), path, options)
  )
  handleWithEvent('files:readPreviewResource', async (event, request: import('../shared/workspace-file-preview').WorkspacePreviewResourceRequest) => {
    return await previewResources.read(request)
  })
  handleWithEvent('files:cancelPreviewResource', async (event, id: string) => {
    previewResources.cancel(id)
  })
  handleWithEvent('files:openHtmlPreview', async (event, workspaceId: string, path: string, content: string) => {
    return await htmlPreviews.open(workspace(config, workspaceId), path, content)
  })
  handleWithEvent('files:releaseHtmlPreview', async (event, id: string) => {
    htmlPreviews.release(id)
  })
  handleWithEvent('files:openMediaStream', async (event, workspaceId: string, path: string) =>
    await mediaStreams.open(workspace(config, workspaceId), path))
  handleWithEvent('files:releaseMediaStream', async (event, id: string) => { mediaStreams.release(id) })
  handleWithEvent('files:mediaStreamStatus', async (event, id: string) => mediaStreams.status(id))
  handleWithEvent('files:openSource', async (event, workspaceId: string, path: string) => fileSources.open(event.sender.id, workspace(config, workspaceId), path))
  handleWithEvent('files:readSource', async (event, id: string, readId: string, offset: number, length: number) => fileSources.read(event.sender.id, id, readId, offset, length))
  handleWithEvent('files:cancelSourceRead', async (event, id: string, readId: string) => { fileSources.cancel(event.sender.id, id, readId) })
  handleWithEvent('files:releaseSource', async (event, id: string) => { bookRealms.releaseSource(event.sender.id, id); await fileSources.release(event.sender.id, id) })
  handleWithEvent('files:comicArchiveEntries', async (event, id: string, operationId: string) => comicArchives.entries(event.sender.id, id, operationId))
  handleWithEvent('files:readComicArchiveEntry', async (event, id: string, operationId: string, path: string) => comicArchives.readEntry(event.sender.id, id, operationId, path))
  handleWithEvent('files:openBook', (event, request: import('@agentmux/editor-extensions/book-reader/protocol').BookOpenRequest) => ipcResult(() => bookRealms.open(event.sender.id, request)))
  handleWithEvent('files:loadBookSection', (event, id: string, index: number) => ipcResult(() => bookRealms.load(event.sender.id, id, index)))
  handleWithEvent('files:unloadBookSection', (event, id: string, index: number) => ipcResult(() => bookRealms.unload(event.sender.id, id, index)))
  handleWithEvent('files:resolveBookHref', (event, id: string, href: string, fromSection?: number) => ipcResult(() => bookRealms.resolve(event.sender.id, id, href, fromSection)))
  handleWithEvent('files:closeBook', (event, id: string) => ipcResult(() => bookRealms.close(event.sender.id, id)))
  handleWithEvent('files:renderDiagram', async (event, request: import('@agentmux/editor-extensions/diagram').FileDiagramRequest) => {
    return await diagramPreviews.render(request)
  })
  handleWithEvent('files:cancelDiagram', async (event, id: string) => {
    diagramPreviews.cancel(id)
  })
  handleWithEvent('files:build', async (event, workspaceId: string, request: import('../shared/file-build').FileBuildRequest) => {
    return await builds.start(workspace(config, workspaceId), request)
  })
  handleWithEvent('files:inspectBuild', async (event, id: string) => {
    return builds.inspect(id)
  })
  handleWithEvent('files:cancelBuild', async (event, id: string) => {
    return await builds.cancel(id)
  })
  handleWithEvent('files:releaseBuild', async (event, id: string) => {
    await builds.release(id)
  })
  handle('files:readBookmark', async (workspaceId: string, path: string) => {
    // 书签读这条走字节而不是 `files.read` 的 string：二进制 `.webloc` 过 utf8 会坏。种类由路径判，
    // 非书签返回 null。一次返回 {url, binary}：url 供 openFile 决定开 Browser 还是退回文本；binary
    // 供「查看源码」判断（二进制那一档不给，§2.7）。读失败/坏文件 url=null，binary 照字节如实报。
    const kind = bookmarkKindForPath(path)
    if (!kind) return null
    const bytes = await files.readBookmarkBytes(workspace(config, workspaceId), path)
    if (!bytes) return { url: null, binary: false }
    return await readBookmark(kind, bytes, runProcess)
  })
  handle('files:write', fileDocuments.write)
  handle('files:observe', async (workspaceId: string, path: string, reportUnsupported?: true) => {
    const key = `${workspaceId}\0${path}`
    return await fileObservations.observe(key, async () => (
      await files.observe(workspace(config, workspaceId), path, () => {
        if (contents.isDestroyed()) return
        contents.send(WORKSPACE_FILE_INVALIDATED_CHANNEL, { workspaceId, path })
      })
    ), reportUnsupported === true ? true : undefined)
  })
  handle('files:unobserve', async (workspaceId: string, path: string) => {
    const key = `${workspaceId}\0${path}`
    await fileObservations.unobserve(key)
  })
  async function localFileForNativeAction(location: FileActionLocation) {
    if (location.kind === 'workspace') return { owner: workspace(config, location.workspaceId), path: location.path }
    const { source } = location
    if (sourceFileNativeHost(source) !== 'local')
      throw new Error('This file is on another Host. Its original location is unavailable to local applications and the local file manager.')
    const resource = await originalNativeFileResource(source, (target, method, query) => args.runtime.sourceFilesCall(target, method, query))
    return { owner: { id: resource.workspaceId, path: resource.workspacePath, hostId: resource.hostId }, path: resource.path }
  }
  handle('files:openSystem', async (location: FileActionLocation) => {
    const { owner, path } = await localFileForNativeAction(location)
    const error = await shell.openPath(await files.localPathForSystemOpen(owner, path))
    if (error) throw new Error(error)
  })
  handle('files:reveal', async (location: FileActionLocation) => {
    const { owner, path } = await localFileForNativeAction(location)
    shell.showItemInFolder(await files.localPathForReveal(owner, path))
  })
  handle('scratch:readTopic', async (workspaceId: string, topicId: string, expectedResource?: import('@agentmux/core/mote-preferences').MotePreferencesTarget['expectedResource']) =>
    await topicKnowledge.readDirectoryTopic(workspace(config, workspaceId, expectedResource), topicId)
  )
  handle('scratch:listTopics', async (workspaceId: string) => {
    const topics = await topicKnowledge.listDirectoryTopics(workspace(config, workspaceId))
    return { topics, issues: topics.issues ?? [] }
  })
  handle('scratch:ensureTopic', async (workspaceId: string, topicId: string) =>
    await args.scratchTopics.ensure(workspace(config, workspaceId), topicId)
  )
  handle('scratch:ensureMote', async (workspaceId: string, topicId: string, expectedResource?: import('@agentmux/core/mote-preferences').MotePreferencesTarget['expectedResource']) =>
    await args.scratchTopics.ensureMote(workspace(config, workspaceId, expectedResource), topicId)
  )
  handle('scratch:setMoteArchived', async (workspaceId: string, topicId: string, archived: boolean, objectKey: string, expectedVersion: string) =>
    await args.scratchTopics.setMoteArchived(workspace(config, workspaceId), topicId, archived, objectKey, expectedVersion))
  handle('scratch:previewMoteAvatar', async (workspaceId: string, topicId: string, input: MoteAvatarInput, objectKey: string) =>
    await args.scratchTopics.previewAvatar(workspace(config, workspaceId), topicId, input, objectKey))
  handle('scratch:saveMoteAvatar', async (workspaceId: string, topicId: string, input: MoteAvatarInput, objectKey: string) =>
    await args.scratchTopics.saveAvatar(workspace(config, workspaceId), topicId, input, objectKey))
  handle('scratch:readMoteAvatar', async (workspaceId: string, topicId: string, ref: MoteAvatarRef, objectKey: string) =>
    await args.scratchTopics.readAvatar(workspace(config, workspaceId), topicId, ref, objectKey))
  handle('scratch:renameTitle', async (workspaceId: string, topicId: string, title: string) =>
    await args.scratchTopics.renameTitle(workspace(config, workspaceId), topicId, title)
  )
  handle('scratch:setWikiEnabled', async (workspaceId: string, topicId: string, enabled: boolean) =>
    await args.scratchTopics.setWikiEnabled(workspace(config, workspaceId), topicId, enabled)
  )
  handle('scratch:resetWiki', async (workspaceId: string, topicId: string) =>
    await args.scratchTopics.resetWiki(workspace(config, workspaceId), topicId)
  )
  const disposeGoalChanges = observeDesktopGoalChanges(args.runtime, (ids, snapshot) => { if (!contents.isDestroyed()) contents.send('demands:changed', ids, snapshot) }, message => { if (!contents.isDestroyed()) contents.send('demands:observationIssue', message) })
  const executeGoal = desktopGoalControl(args.runtime)
  const originalDiscussionAgent = async (hostId: string, agentSessionId: string) => {
    const clients = args.runtime.rpcClients().filter(item => item.hostId === hostId)
    if (clients.length !== 1) throw new AgentMuxError('The exact original discussion Host is unconfirmed. Its saved relationship is retained.', 'GOAL_DISCUSSION_UNCONFIRMED')
    const client = clients[0]!.client, agent = await client.inspectAgentCreation(agentSessionId)
    const current = args.runtime.rpcClients().filter(item => item.hostId === hostId)
    if (current.length !== 1 || current[0]!.client !== client) throw new AgentMuxError('The original discussion Core owner changed during observation. Its binding and Session remain retained.', 'GOAL_DISCUSSION_UNCONFIRMED')
    if (agent.kind !== 'agent' || agent.agentSessionId !== agentSessionId || agent.hostId !== 'local' && agent.hostId !== hostId) throw new AgentMuxError('The original discussion Core Session is unconfirmed. No replacement was selected.', 'GOAL_DISCUSSION_UNCONFIRMED')
    return { ...agent, hostId }
  }
  handleWithEvent('goals:handoffDiscussion', async (event, input: import('@agentmux/host/goal-discussion-bindings').GoalDiscussionHandoff) => {
    return handoffGoalDiscussion(input, { spatial: spatialState,
      goal: async goalId => (await args.runtime.callOriginalCore('local', 'goal.inspect', { goalId },
        { principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } })).goal,
      agent: originalDiscussionAgent })
  })
  handle('goals:execute', (request: AgentMuxControlRequest) =>
    sessionInputOperationResult(() => executeGoal(parseAgentMuxControlRequest(request))))
  handleWithEvent('demands:delegation', async (event, method: DesktopGoalDelegationMethod, input: GoalDelegationParamsMap[DesktopGoalDelegationMethod]) => {
    if (!DESKTOP_GOAL_DELEGATION_METHODS.includes(method)) throw new AgentMuxError('This action requires its exact public Goal operation.', 'INVALID_CONTROL_REQUEST')
    const request = parseGoalDelegationParams(method, input)
    if (method === 'goal.plan.assignment' && !('expectedOwner' in request && request.expectedOwner))
      throw new AgentMuxError('Open the original Goal to confirm its Runtime and namespace before changing a node.', 'INVALID_CONTROL_REQUEST')
    return callUserRpc(method, request)
  })
  handle('demands:list', async () => readDesktopGoals(args.runtime))
  handleWithEvent('demands:inputEpoch', async (event, input: import('@agentmux/core').AgentMuxRpcParams<'goal.input.epoch'>) =>
    await callUserRpc('goal.input.epoch', input))
  handleWithEvent('demands:inspectDispatch', async (event, reference: GoalDispatchReference) => { assertGoalDispatchReference(reference)
    return (await callUserRpc('goal.inspect', { goalId: reference.goalId })).goal?.dispatches?.find(item => item.operationId === reference.operationId) ?? null
  })
  handleWithEvent('demands:reconcileDispatch', async (event, reference: GoalDispatchReference) => { assertGoalDispatchReference(reference)
    return reconcileDesktopGoalDispatch(args.runtime, reference)
  })
  const pmoGoal = async (intent: GoalPmoIntent) => {
    assertGoalPmoIntent(intent)
    const result = await executeGoal({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, operation: 'demand.show', requestId: mintObjectId(), demandId: intent.goalId })
    const goal = result.operation === 'demand.show' && result.demand ? hostGoalRecord(result.demand) : null
    if (!goal || intent.creationOperationId !== undefined && goal.creationOrigin?.operationId !== intent.creationOperationId)
      throw new AgentMuxError('The exact original PMO Goal creation is unconfirmed. Keep the Goal and original request.', 'CONTROL_REQUEST_CONFLICT')
    return goal
  }
  const confirmPmoParticipation = async (intent: GoalPmoIntent, control: AgentSessionControl, operationId: string, evidence: 'creation-input' | 'prompt-input') => {
    return confirmDesktopGoalParticipation(args.runtime, { goalId: intent.goalId,
      ...(intent.creationOperationId === undefined ? {} : { creationOperationId: intent.creationOperationId }),
      hostId: control.hostId, agentSessionId: control.agentSessionId, expectedRun: control.run, operationId, evidence })
  }
  handleWithEvent('demands:reconcilePmoCreation', async (event, intent: GoalPmoIntent, hostId: string, agentSessionId: string, createOperationId: string) => {
    const created = await args.runtime.agentCreation(hostId, agentSessionId)
    if (created.kind === 'retired-agent' || !created.creation?.createdRun) throw new AgentMuxError('The original PMO creation Run is unconfirmed. Its Goal and source operation are retained.', 'CONTROL_UNAVAILABLE')
    return confirmPmoParticipation(intent, { kind: 'agent', hostId, agentSessionId, run: created.creation.createdRun }, createOperationId, 'creation-input')
  })
  handleWithEvent('demands:reconcilePmoInput', async (event, intent: GoalPmoIntent, session: AgentSessionControl, operationId: string) => {
    return confirmPmoParticipation(intent, session, operationId, 'prompt-input')
  })
  const disposeToolkitIpc = registerToolkitIpc(toolkit, handleWithEvent)

  registerPerformanceCaptureIpc(metrics, (channel, handler) => handleWithEvent(channel, (event, input) => {
    return handler(event, input)
  }))
  if (args.performanceHeap) registerHeapSnapshotFileIpc(args.performanceHeap, args.window, currentRendererCaptureTarget,
    (channel, handler) => handleWithEvent(channel, (event, input) => {
      return handler(event, input)
    }))

  handleWithEvent('notesStorage:inspect', async (_event, operationId?: string) => notesStorageOwner.call('notebook.storage.inspect', operationId === undefined ? {} : { operationId }))
  handleWithEvent('notesStorage:change', async (_event, input: import('@agentmux/core/notebook-store').NotesStorageChange) => notesStorageOwner.call('notebook.storage.change', input))
  const disposeNotebook = notebookStore.subscribe(observation => {
    if (!args.window.isDestroyed() && !contents.isDestroyed()) contents.send('notebook:changed', observation)
  })
  const notebookActor = { kind: 'user' as const, id: 'local-user:' + (process.getuid?.() ?? 'current') }
  handleWithEvent('notebook:resolve', async (event, input: import('../shared/notebook-observation').NotebookResolveRequest) => {
    return notebookObservation.requests.resolve(event.sender, input)
  })
  handleWithEvent('notebook:graph', async (event, input: import('../shared/notebook-observation').NotebookGraphRequest) => {
    return notebookObservation.requests.graph(event.sender, input)
  })
  handleWithEvent('notebook:content', async (event, input: import('../shared/notebook-observation').NotebookContentRequest) => {
    return notebookObservation.requests.content(event.sender, input)
  })
  handleWithEvent('notebook:cancelObservation', (event, requestId: string) => {
    notebookObservation.requests.cancel(event.sender, requestId)
  })
  handleWithEvent('notebook:actor', async event => { return notebookActor })
  handleWithEvent('notebook:read', async event => { await notesStorageReady; return notebookStore.read() })
  handleWithEvent('notebook:inspectCopyOperation', (_event, operationId: string) => notebookStore.inspectCopyOperation(operationId))
  handleWithEvent('notebook:readLibrary', async () => { await notesStorageReady; return notebookStore.readLibrary() })
  handleWithEvent('notebook:apply', (_event, input: NotebookWrite) => ipcResult(() => notebookStore.apply(input, notebookActor)))
  const moteAvatarSources = new MoteAvatarSeriesOwner({ userRoot: join(homedir(), '.agentmux', 'avatars'), builtinRoot: join(app.getAppPath(), 'resources', 'avatar-series') })
  const moteAvatarWriter = createMoteAvatarWriter(configOwner,moteAvatarSources,args.scratchTopics,args.configStore)
  const moteAvatars = new MoteAvatarControl(moteAvatarSources, moteAvatarWriter, async path => {
    const error = await shell.openPath(path)
    if (error) throw Object.assign(new Error('The avatar folder could not be opened. Its created files are retained. ' + error), { code: 'AVATAR_SERIES_REVEAL_FAILED' })
  })
  handleWithEvent('moteAvatars:list', async event => {
    return moteAvatars.call('space.mote.avatar.list', {})
  })
  handleWithEvent('moteAvatars:preview', async (event, params: MoteAvatarSeriesParameterMap['space.mote.avatar.preview']) => {
    return moteAvatars.call('space.mote.avatar.preview', params)
  })
  handleWithEvent('moteAvatars:read', async (event, params: MoteAvatarWriteParameterMap['space.mote.avatar.read']) => {
    return sessionInputOperationResult(() => callUserRpc('space.mote.avatar.read', params))
  })
  handleWithEvent('moteAvatars:createSeries', async (event, params: MoteAvatarSeriesParameterMap['space.mote.avatar.series.create']) => {
    return moteAvatars.call('space.mote.avatar.series.create', params)
  })
  handleWithEvent('moteAvatars:revealSeries', async (event, params: MoteAvatarSeriesParameterMap['space.mote.avatar.series.reveal']) => {
    return moteAvatars.call('space.mote.avatar.series.reveal', params)
  })
  handleWithEvent('moteAvatars:save', async (event, params: MoteAvatarWriteParameterMap['space.mote.avatar.save']) => {
    return sessionInputOperationResult(() => callUserRpc('space.mote.avatar.save', params))
  })
  const topicKnowledge = new TopicKnowledgeOwner(args.scratchTopics, files, () => workspace(config, SCRATCH_WORKSPACE_ID))
  topicKnowledge.setFileReadPort(publicFiles)
  const topicSpatial = new TopicSpatialOwner({ state: spatialState, inbox: topicKnowledge,
    workspace: () => workspace(config, SCRATCH_WORKSPACE_ID), topics: () => topicKnowledge.listTopicSnapshots(),
    categories: () => topicKnowledge.listCategories(), ensureDefaultCategory: () => topicKnowledge.ensureDefaultCategoryContent() })
  topicKnowledge.setSpatialPort(topicSpatial)
  const spaceObjectImages = new SpaceObjectImages(async target => {
    if (target.kind === 'category') return topicKnowledge.categoryAppearanceDirectory(target.categoryId, target.objectKey)
    return { hostId: workspace(config, target.workspaceId).hostId,
      directoryPath: await topicKnowledge.topicAppearanceDirectory(target.workspaceId, target.topicId, target.objectKey) }
  })
  handleWithEvent('spaceObjects:appearance', async (event, target: SpaceObjectImageTarget) => { return spaceObjectImages.appearance(target)
  })
  handleWithEvent('spaceObjects:previewAvatar', async (event, target: SpaceObjectImageTarget, input: ObjectAvatarInput) => { return spaceObjectImages.preview(target, input)
  })
  const objectAvatars = new SpaceObjectAvatarOwner(configOwner, args.configStore, spaceObjectImages,
    createSpaceObjectAvatarResolver(configOwner, topicKnowledge, spatialState))
  handleWithEvent('spaceObjects:avatar', (_event, method: import('@agentmux/core/object-avatar').ObjectAvatarMethod, input: unknown) => {
    if (!isObjectAvatarMethod(method)) throw new Error('Choose an exact original object avatar method.')
    return sessionInputOperationResult(() => callUserRpc(method, input as never))
  })
  handleWithEvent('spaceObjects:readAvatar', async (event, target: SpaceObjectImageTarget, ref: ObjectAvatarRef) => { return spaceObjectImages.read(target, ref)
  })
  handleWithEvent('agentPromotions:call', async (_event, method: import('@agentmux/core/agent-promotion').AgentPromotionMethod, params: import('@agentmux/core/agent-promotion').AgentPromotionParams<import('@agentmux/core/agent-promotion').AgentPromotionMethod>) => {
    if (method !== 'agent.promote.inspect' && method !== 'agent.promote.apply') throw new Error('Choose an exact Agent promotion operation.')
    return sessionInputOperationResult(() => callUserRpc(method, params))
  })
  handleWithEvent('topics:call', async (event, method: import('@agentmux/core').TopicMethod, params: import('@agentmux/core').TopicParams<import('@agentmux/core').TopicMethod>) => {
    return ipcResult(() => args.runtime.callOriginalCore('local', method, params as never, { transport: 'unix' }))
  })
  const disposeSpatial = spatialState.subscribe(state => {
    if(!args.window.isDestroyed() && !contents.isDestroyed()) contents.send('spatial:changed',state)
  })
  const linkPublications=new Map<string,import('@agentmux/core').SpaceLinkParams['space.link.ensure']>()
  handleWithEvent('spatial:ensureLink',async (_event,input:{spaceId:string;eventId?:string;operationId:string})=>{
    if(!input || Object.keys(input).some(key=>!['spaceId','eventId','operationId'].includes(key))) throw new Error('Use the exact original Mote publication fields.')
    const {owner} = await callUserRpc('runtime.owner.identity',{})
    const original=linkPublications.get(input.operationId)
    if(original && (original.target.spaceId!==input.spaceId || original.target.eventId!==input.eventId)) throw new Error('This original link publication belongs to another target.')
    const request = original ?? parseSpaceLinkParams('space.link.ensure',{target:{runtimeId:owner.runtimeId,spaceId:input.spaceId,...(input.eventId===undefined?{}:{eventId:input.eventId})},operationId:input.operationId})
    linkPublications.set(input.operationId,request)
    const result=parseSpaceLinkResult('space.link.ensure',await callUserRpc('space.link.ensure',request),request)
    linkPublications.delete(input.operationId)
    return result
  })
  handleWithEvent('spatial:read',async event=>{return spatialState.readForLayout()})
  const spatialOwner = (expectedRuntimeId?: string) => callUserRpc('runtime.owner.identity',
    expectedRuntimeId === undefined ? {} : { expectedRuntimeId })
  // A persisted Runtime survives Host restarts. Fence each call to the incarnation observed for this attempt.
  async function callSpatialOwner<M extends 'agent.open' | 'space.inspect'>(method: M, input: import('@agentmux/core').AgentMuxRpcParams<M>, expectedRuntimeId?: string) {
    if (expectedRuntimeId === undefined) return callUserRpc(method, input)
    const { owner } = await spatialOwner(expectedRuntimeId)
    return callUserRpc(method, input, { runtimeFence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId } })
  }
  handleWithEvent('spatial:owner', (_event, expectedRuntimeId?: string) => spatialOwner(expectedRuntimeId))
  handleWithEvent('spatial:openAgent', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'agent.open'>, expectedRuntimeId?: string) =>
    ipcResult(() => callSpatialOwner('agent.open', input, expectedRuntimeId)))
  handleWithEvent('spatial:inspectOperation', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'space.inspect'>, expectedRuntimeId?: string) =>
    callSpatialOwner('space.inspect', input, expectedRuntimeId))
  handleWithEvent('spatial:commit', (_event, input: import('@agentmux/core/spatial-graph').AgentMuxSpatialCommit) =>
    ipcResult(() => spatialState.commitLayout(input)))
  handleWithEvent('spatial:renameLabel', async (event, input: import('@agentmux/core/spatial-graph').AgentMuxDisplayLabelMutation) => {
    if (!input || Object.keys(input).some(key => !['operationId', 'target', 'value', 'source', 'expectedNameRevision'].includes(key)) ||
        !input.target || !['agent-session', 'tab', 'zone'].includes(input.target.kind)) throw new Error('An exact supported label mutation is required.')
    const current = await spatialState.readForLayout()
    const regions = current?.graph.regions.filter(region => input.target.kind === 'agent-session' && region.agentSessionId === input.target.id) ?? []
    const tab = current?.graph.tabs.find(tab => input.target.kind === 'tab' && tab.tabId === input.target.id)
    const zone = current?.graph.zones.find(zone => input.target.kind === 'zone' && zone.zoneId === input.target.id)
    const sessions = input.target.kind !== 'agent-session' ? [] : args.runtime.rpcClients().flatMap(({ hostId, client }) => {
      try { return [{ hostId, session: client.agentSession(input.target.id) }] } catch { return [] }
    })
    const known = current && (tab || zone || regions.length > 0 || sessions.length > 0 ||
      (input.target.kind === 'agent-session' && displayLabel(current.graph, input.target)))
    if (!known) throw new Error('The original name target is unobserved. Keep the name and restore its original workface before retrying.')
    const context = desktopNameContext('spatial:renameLabel', event.sender, contents, args.window.id)
    const onlyRegion = regions.length === 1 ? regions[0] : undefined
    const regionTab = onlyRegion && current!.graph.tabs.find(tab => tab.tabId === onlyRegion.tabId)
    const onlySession = sessions.length === 1 ? sessions[0] : undefined
    return spatialState.mutateDisplayLabel(input, { ...context, source: input.source === 'manual' ? context.source : input.source,
      location: { ...context.location, targetKind: input.target.kind, targetId: input.target.id,
        workspaceId: tab?.workspaceId ?? zone?.workspaceId ?? regionTab?.workspaceId ?? null,
        tabId: tab?.tabId ?? onlyRegion?.tabId ?? null, regionId: onlyRegion?.regionId ?? null,
        agentSessionId: input.target.kind === 'agent-session' ? input.target.id : null,
        runId: onlySession?.session.run.runId ?? onlyRegion?.runId ?? null,
        hostId: onlySession?.hostId ?? zone?.hostId ?? onlyRegion?.execution?.hostId ?? null,
        cwd: onlySession?.session.workspacePath ?? zone?.directoryPath ?? onlyRegion?.execution?.cwd ?? null } })
  })
  handleWithEvent('spatial:retainLabels', async (event, values: { target: import('@agentmux/core/spatial-graph').AgentMuxNameTarget; value: string }[]) => {
    if (!Array.isArray(values) || values.some(value => !value?.target || !['agent-session', 'tab', 'zone'].includes(value.target.kind))) throw new Error('Only observed original display names may be retained.')
    return spatialState.retainDisplayLabels(values)
  })
  handleWithEvent('spatial:nameHistory', async (event, input: { target?: import('@agentmux/core/spatial-graph').AgentMuxNameTarget; afterId?: string; limit?: number } = {}) => { return spatialState.queryNameChanges(input)
  })
  handleWithEvent('spatial:confirmNameCommit', async (event, operationId: string) => {
    if (typeof operationId !== 'string' || !operationId) throw new Error('An exact original name operation is required.')
    return spatialState.confirmNameCommit(operationId)
  })
  handleWithEvent('ui:readObjectAvatarRequests', (_event, target: import('@agentmux/core/object-avatar').SpaceObjectImageTarget) => ipcResult(() => workbenchUserState.readObjectAvatarRequests(target)))
  handleWithEvent('ui:keepObjectAvatarRequest', (_event, request: import('../shared/object-avatar-request').ObjectAvatarAssetRequest) => ipcResult(() => workbenchUserState.keepObjectAvatarRequest(request)))
  handleWithEvent('ui:retireObjectAvatarRequest', (_event, request: import('../shared/object-avatar-request').ObjectAvatarAssetRequest) => ipcResult(() => workbenchUserState.retireObjectAvatarRequest(request)))
  handleWithEvent('ui:readTerminalRegionReading', (_event, regionId: string) => ipcResult(() => workbenchUserState.readTerminalRegionReading(regionId)))
  handleWithEvent('ui:writeTerminalRegionReading', (_event, regionId: string, value: import('../shared/workbench-user-state').TerminalRegionReadingRecord | null) =>
    ipcResult(() => workbenchUserState.writeTerminalRegionReading(regionId, value)))
  handleWithEvent('ui:readFileViewReading', (_event, owner: import('../shared/workbench-user-state').FileViewReadingOwner) => ipcResult(() => {
    return workbenchUserState.readFileViewReading(owner)
  }))
  handleWithEvent('ui:writeFileViewReading', (_event, record: import('../shared/workbench-user-state').FileViewReadingRecord) => ipcResult(() => {
    return workbenchUserState.writeFileViewReading(record)
  }))
  handle('ui:surveyDeriveHistory', (profileId: string, change?: import('../shared/survey-derive-history.js').SurveyDeriveHistoryChange) =>
    ipcResult(() => workbenchUserState.surveyDeriveHistory(profileId, change)))
  handleWithEvent('ui:readSourceSetupDraft', event => ipcResult(() => {
    assertAppDocumentSender(event, contents, args.appDocumentSources())
    return workbenchUserState.readSourceSetupDraft()
  }))
  handleWithEvent('ui:writeSourceSetupDraft', (event, expected: string | null,
    value: import('../shared/source-setup-draft').SavedSourceSetupDraft | null) => ipcResult(() => {
    assertAppDocumentSender(event, contents, args.appDocumentSources())
    return workbenchUserState.writeSourceSetupDraft(expected, value)
  }))
  handleWithEvent('ui:readKnowledgeDraft', (event, key: string) => ipcResult(() => {
    assertAppDocumentSender(event, contents, args.appDocumentSources())
    return workbenchUserState.readKnowledgeDraft(key)
  }))
  handleWithEvent('ui:writeKnowledgeDraft', (event, key: string, expected: string | null,
    value: import('../shared/topic-knowledge-draft').SavedKnowledgeDraft | null) => ipcResult(() => {
    assertAppDocumentSender(event, contents, args.appDocumentSources())
    return workbenchUserState.writeKnowledgeDraft(key, expected, value)
  }))
  handleWithEvent('ui:readSideQuestionDraft', (event, owner: import('../shared/side-question-draft').SideQuestionDraftOwner) => ipcResult(() => {
    assertAppDocumentSender(event, contents, args.appDocumentSources())
    return workbenchUserState.readSideQuestionDraft(owner)
  }))
  handleWithEvent('ui:readAttentionQuestionDraft', (event, owner: import('../shared/attention-question-draft').AttentionQuestionDraftOwner) => ipcResult(() => {
    assertAppDocumentSender(event, contents, args.appDocumentSources())
    return workbenchUserState.readAttentionQuestionDraft(owner)
  }))
  handleWithEvent('ui:editAttentionQuestionDraft', (event, owner: import('../shared/attention-question-draft').AttentionQuestionDraftOwner,
    delta: import('@agentmux/core').AgentMuxQuestionAnswer[]) => ipcResult(() => {
    assertAppDocumentSender(event, contents, args.appDocumentSources())
    return workbenchUserState.editAttentionQuestionDraft(owner, delta)
  }))
  handleWithEvent('ui:writeSideQuestionDraft', (event, owner: import('../shared/side-question-draft').SideQuestionDraftOwner,
    expected: string | null, value: import('../shared/side-question-draft').SavedSideQuestionDraft | null) => ipcResult(() => {
    assertAppDocumentSender(event, contents, args.appDocumentSources())
    return workbenchUserState.writeSideQuestionDraft(owner, expected, value)
  }))
  handleWithEvent('workbenchClose:call', async (event, method: SpaceCloseMethod, value: unknown): ReturnType<import('../shared/contracts.js').AgentMuxPreloadApi['workbenchClose']['call']> => ipcResult(async () => {
    if (!Object.hasOwn(SPACE_CLOSE_METHODS, method)) throw new AgentMuxError('Choose one original workface close operation.', 'INVALID_CONTROL_REQUEST')
    const actor = { kind: 'user' as const, id: `local-user:${process.getuid?.() ?? 'current'}` }
    const assertCurrent = () => assertAppDocumentSender(event, contents, args.appDocumentSources())
    const context: SpaceCloseContext = { actor, assertCurrent, originalContext: { principal: actor, transport: 'unix', assertCurrent } }
    return await workbenchClose.call(method, parseSpaceCloseParams(method, value), context)
  }))
  // The native frame can outlive a projection. Only full hydration changes
  // its write baseline. Diagnostic reads never grant a new writer generation.
  let workbenchWriter: { hydration: string } | undefined
  handleWithEvent('ui:readWorkbenchState', (event, hydration?: string) => {
    if (hydration === undefined) return workbenchUserState.read()
    if (typeof hydration !== 'string' || !hydration) throw new Error('The Desktop hydration identity is missing.')
    return workbenchUserState.read(() => {
      assertAppDocumentSender(event, contents, args.appDocumentSources())
      workbenchWriter = { hydration }
    }).then(document => {
      // Only the admitted Desktop document knows the user's Survey collection.
      // Do not hold up restoration while the Host checks legacy workfaces.
      if (document && config.workspaces.some(item => item.id === SCRATCH_WORKSPACE_ID && !item.closeout)) {
        void topicSpatial.upgradeInboxWorkfaces(() => workbenchUserState.readSurveyZoneIds()).then(report => {
          if (report.issues.length) console.warn('Inbox upgrade deferred:', report.issues.map(issue => issue.message))
        }).catch(error => console.warn('Inbox upgrade deferred. Original workfaces are retained.', error))
      }
      return document
    })
  })
  handleWithEvent('ui:readWorkbenchInputArchive', (_event, query: unknown) => ipcResult(() =>
    workbenchUserState.readInputArchive(parseWorkbenchInputArchiveQuery(query))))
  handleWithEvent('ui:readStorageRecovery', () => args.runtime.readStorageRecovery())
  const retention = args.runtime.storageRetention
  handleWithEvent('storageRetention:inspect', (_event, ...input: Parameters<typeof retention.inspect>) => ipcResult(() => retention.inspect(...input)))
  handleWithEvent('storageRetention:preview', (_event, ...input: Parameters<typeof retention.preview>) => ipcResult(() => retention.preview(...input)))
  handleWithEvent('storageRetention:apply', (_event, ...input: Parameters<typeof retention.apply>) => ipcResult(() => retention.apply(...input)))
  const recovery = createWorkbenchRecoveryApi(args.runtime, workbenchUserState)
  handleWithEvent('workbenchRecovery:inspect', () => ipcResult(() => recovery.inspect()))
  handleWithEvent('workbenchRecovery:prepare', (_event, input: Parameters<typeof recovery.prepare>[0]) => ipcResult(() => recovery.prepare(input)))
  handleWithEvent('workbenchRecovery:apply', (event, input: Parameters<typeof recovery.apply>[0]) => ipcResult(() =>
    recovery.apply(input, () => assertAppDocumentSender(event, contents, args.appDocumentSources()))))
  handleWithEvent('workbenchRecovery:check', (_event, input: Parameters<typeof recovery.check>[0]) => ipcResult(() => recovery.check(input)))
  handleWithEvent('workbenchRecovery:rebuild', (event, owner: Parameters<typeof recovery.rebuild>[0]) => ipcResult(() =>
    recovery.rebuild(owner, () => assertAppDocumentSender(event, contents, args.appDocumentSources()))))
  handleWithEvent('workbenchRecovery:signingInspect', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'storage.signing.inspect'>) =>
    ipcResult(() => args.runtime.callOriginalCore('local', 'storage.signing.inspect', input, { transport: 'unix' })))
  handleWithEvent('workbenchRecovery:signingReplace', (event, input: import('@agentmux/core').AgentMuxRpcParams<'storage.signing.replace'>) =>
    ipcResult(() => {
      assertAppDocumentSender(event, contents, args.appDocumentSources())
      return args.runtime.callOriginalCore('local', 'storage.signing.replace', input, { transport: 'unix' })
    }))
  handleWithEvent('browser:historyPersistence', async (_event, retry?: true) => {
    if (retry === true) await browserOperationJournal.retryPersistence()
    return browserOperationJournal.persistenceStatus()
  })
  const runtimeRecovery = args.runtimeIdentityRecovery
  const openRecoveredRuntime = async (runtimeId: string | undefined, signal: AbortSignal) =>
    (await args.runtime.callOriginalCore('local', 'runtime.owner.identity', runtimeId ? { expectedRuntimeId: runtimeId } : {}, { signal })).owner
  handleWithEvent('ui:readLocalRuntimeRecovery', () => runtimeRecovery?.observe() ?? null)
  handleWithEvent('ui:retryLocalRuntimeRecovery', async () => await runtimeRecovery?.retry(openRecoveredRuntime) ?? null)
  const nativeRuntimeRepair = nativeRuntimeRepairForWindow(args.window, async target => {
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: defaultAgentMuxControlSocketPath() } })
    try {
      const { owner } = await rpc.call('runtime.owner.identity', {})
      if (owner.availability !== 'connected' || owner.ctxmux) return false
      const { catalog } = await rpc.call('space.inspect', { target: { regionId: target.regionId } }, {
        runtimeFence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
      })
      return catalog.regions.some(region => region.kind === 'agent' && region.regionId === target.regionId &&
        region.tabId === target.tabId && region.agentSessionId === target.agentSessionId &&
        region.execution?.hostId === 'local' && (!region.execution.runtimeId || region.execution.runtimeId === owner.runtimeId))
    } finally { await rpc.dispose() }
  })
  handleWithEvent('ui:readRuntimeVersion', () => readRuntimeVersion(args.loadedPackage ?? null))
  handleWithEvent('ui:readNativeRuntimeRepair', (_event, target: unknown, receiptOnly: unknown) =>
    nativeRuntimeRepair.observe(target, receiptOnly === true))
  handleWithEvent('ui:requestNativeRuntimeRepair', (event, target: unknown, chooseReview: unknown) => nativeRuntimeRepair.request(target, chooseReview === true,
    () => assertAppDocumentSender(event, contents, args.appDocumentSources())))
  handleWithEvent('ui:retireUnstartedNativeRuntimeRepair', (event, target: unknown) =>
    nativeRuntimeRepair.retireUnstarted(target, () => assertAppDocumentSender(event, contents, args.appDocumentSources())))
  handleWithEvent('ui:prepareMeshIdentity', async (event, runtimeId?: string) => {
    assertAppDocumentSender(event, contents, args.appDocumentSources())
    if (runtimeId !== undefined && (typeof runtimeId !== 'string' || !runtimeId.trim() || runtimeId.length > 200)) throw new Error('The original Mesh identity reference is invalid.')
    if (!args.meshIdentity) throw new Error('Separate Mesh identity setup requires AgentMux Desktop.')
    const owner = await args.meshIdentity.prepare(runtimeId)
    assertAppDocumentSender(event, contents, args.appDocumentSources())
    return owner
  })
  handleWithEvent('ui:createStorageBackup', (_event, owner: import('@agentmux/core').AgentMuxRuntimeFence) => args.runtime.createStorageBackup(owner))
  handleWithEvent('ui:importWorkbenchState', (_event, value: string) => workbenchUserState.importIfAbsent(value))
  handleWithEvent('ui:writeWorkbenchState', (event, request: import('../shared/workbench-user-state').WorkbenchUserStateWrite, hydration?: string) => {
    const writer = workbenchWriter ?? event.senderFrame!
    return workbenchUserState.writeFromRenderer(writer, request, () =>
      (!workbenchWriter || workbenchWriter === writer && workbenchWriter.hydration === hydration) &&
      isAppDocumentSender(event, contents, args.appDocumentSources()))
  })
  handleWithEvent('ui:requestStorageFlush', async (_event, options?: { includeFileViewReading?: true }) => {
    if (options?.includeFileViewReading === true) await workbenchUserState.flushFileViewReadings()
    // All Renderer batches await the real writer before this checkpoint. Reads
    // share that owner's queue; Chromium directory presence is no save receipt.
    const current = await workbenchUserState.read()
    const observation = workbenchUserState.observe()
    if (current === null || observation.contentDigest !== observation.lastConfirmedWrite?.contentDigest) {
      throw new Error('The current Desktop user state has no matching writer acknowledgement. Original inputs are retained; retry saving through this owner.')
    }
  })
  handleWithEvent('ui:recordStartupFailure', (event, input: unknown) => {
    return args.onRendererStartupFailure?.(input) ?? false
  })
  handleWithEvent('ui:rendererUpdateReady', (event, token: string) => {
    args.onRendererUpdateReady?.(token)
  })
  handleWithEvent('ui:openObjectLink', (_event, rawUrl: string, source?: unknown) =>
    openDesktopObjectLink(args.spatialLinks, browsers, rawUrl, source))
  handleWithEvent('ui:inspectDefaultBrowser', event => { return inspectDefaultBrowser() })
  handleWithEvent('ui:openDefaultBrowserSettings', event => { return openDefaultBrowserSettings() })
  handleWithEvent('ui:hasPendingSurveyPage', () => Boolean(args.webLinks?.hasPendingPage() || args.webFiles?.hasPendingPage()))
  handleWithEvent('ui:spatialLinksReady', event => {
    args.spatialLinks?.ready((request, signal) => executeControl(request, undefined, signal), message => contents.send('ui:spatialLinkIssue', message),
      async (capsuleId, operationId, signal, placement) => await args.runtime.callOriginalCore('local', 'capsule.open', {
        capsuleId, operationId, ...(placement === undefined ? {} : { placement }) },
        { transport: 'unix', principal: { kind: 'user', id: `local-user:${process.getuid?.() ?? 'current'}` }, signal }),
      { focusMote: async (request, signal) => ({operation:'focus',...await callUserRpc('app.focus',{target:request.target,inputPolicy:request.inputPolicy,operationId:request.requestId},{signal})}),
        locate: (input, signal) => callUserRpc('node.locate', input, { signal }),
        openCapsule: (input, signal) => remoteCapsules.openRemoteCapsule(input, signal) })
    args.webLinks?.ready((request, signal) => controlBridge.execute(request, signal), message => contents.send('ui:spatialLinkIssue', message))
    args.webFiles?.ready((request, signal) => controlBridge.execute(request, signal), message => contents.send('ui:spatialLinkIssue', message))
  })
  const screenshotPins = new ScreenshotPins({ hostId: 'local', appearance: () => config.appearance,
    copy: image => getDesktopNativeUiOwner().writeClipboardImage(image) })
  const pinScreenshot = (image: import('../shared/contracts').BrowserPng, operationId: string, origin?: import('@agentmux/core').ImageOrigin) => screenshotPins.call('image.pin', {
    hostId: 'local', operationId, image: { format: 'png', data: image.dataUrl.slice('data:image/png;base64,'.length), width: image.width, height: image.height, scale: 1 },
    ...(origin ? { origin } : {})
  }, { actor: { kind: 'user', id: `local-user:${process.getuid?.() ?? 'current'}` } })
  const inspectScreenshotPin = (operationId: string) => screenshotPins.call('image.inspect', { hostId: 'local', operationId },
    { actor: { kind: 'user', id: `local-user:${process.getuid?.() ?? 'current'}` } })
  // Gives focus back to the app that was in front when the capture started. app.hide() is macOS ⌘H for AgentMux:
  // it hides every AgentMux window, including a workbench that was visible but not in front, which comes back
  // from the Dock or ⌘Tab. Nothing is minimized or closed. An open pin must stay on screen, so AgentMux is not hidden then.
  const returnScreenshotFocus = () => { if (!screenshotPins.hasOpenPins()) app.hide() }
  const copyScreenshotText = (text: string) => getDesktopNativeUiOwner().writeClipboardText(text)
  let captureTimingWrite = Promise.resolve()
  let latestCaptureTimingRequest = ''
  const captureSurface = new CaptureSurface({ native: getNativeDesktopOwner, appearance: () => config.appearance, pin: pinScreenshot,
    copyText: copyScreenshotText, returnFocus: returnScreenshotFocus, recordTiming: timing => {
      if (!timing.final) latestCaptureTimingRequest = timing.requestId
      // Keep captures ordered even when a previous diagnostic write is slow; failure is reported by CaptureSurface.
      const write = captureTimingWrite.then(() => timing.requestId === latestCaptureTimingRequest
        ? writeFile(join(app.getPath('userData'), 'capture-timing.json'), JSON.stringify(timing) + '\n') : undefined)
      captureTimingWrite = write.catch(() => {})
      return write
    } })
  // The editor returns focus only when no other AgentMux window has focus.
  const screenshotEditor = new SystemScreenshotEditor(() => config.appearance, { pin: pinScreenshot, inspectPin: inspectScreenshotPin,
    returnFocus: returnScreenshotFocus, copyText: copyScreenshotText,
    ...(process.platform === 'darwin' ? { recognizeText: (image: import('../shared/contracts').BrowserPng) => getNativeDesktopOwner().recognizeText(image) } : {}),
    originalFiles: window => new ScreenshotOriginalFiles({
      chooseOpen: async () => { const choice = await dialog.showOpenDialog(window, { title: 'Open editable original', filters: [{ name: 'Editable annotation', extensions: ['json'] }], properties: ['openFile'] }); return choice.canceled ? null : choice.filePaths[0] ?? null },
      chooseSave: async defaultName => { const choice = await dialog.showSaveDialog(window, { title: 'Save editable original · contains the source image', defaultPath: defaultName, filters: [{ name: 'Editable annotation', extensions: ['json'] }] }); return choice.canceled ? null : choice.filePath ?? null },
      worker: { helperPath: join(import.meta.dirname, '../../resources/bin/agentmux-workspace-move'), workerSource: LOCAL_WORKER_SOURCE }
    }) })
  const screenshotCountdown = new ScreenshotCountdown(() => config.appearance)
  const screenshotSources = new ScreenshotSourcePicker({ native: getNativeDesktopOwner, appearance: () => config.appearance })
  handleWithEvent('ui:pinScreenshot', async (event, input: import('../shared/screenshot-output').ScreenshotPngExport) => {
    return await pinScreenshot(input.image, input.operationId)
  })
  handleWithEvent('ui:inspectScreenshotPin', async (_event, operationId: string) => await inspectScreenshotPin(operationId))
  handleWithEvent('ui:exportScreenshot', async (event, input: import('../shared/screenshot-output').ScreenshotPngSave) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    if (!parent) throw new Error('The original image window closed. Your image is kept.')
    return await saveScreenshotPng(input.image, parent, { capturedAt: input.capturedAt })
  })
  const reportScreenshotIssue = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.warn('Screen capture:', error)
    try { if (!contents.isDestroyed()) contents.send('ui:screenshotIssue', message) }
    catch (deliveryError) { console.warn('Screenshot issue delivery is unconfirmed:', deliveryError) }
    if (!BrowserWindow.getFocusedWindow() && Notification.isSupported())
      new Notification({ title: 'Screen capture needs attention', body: message }).show()
  }
  const captureSequences = new CaptureSequenceOwner({ directory: join(app.getPath('userData'), 'capture-sequences'), home: app.getPath('home'),
    appearance: () => config.appearance, native: getDesktopNativeUiOwner, select: async mode => {
      let selected: { image: import('../shared/contracts').BrowserPng; source: import('../shared/system-screenshot-editor').ScreenshotCaptureSource; background?: import('../shared/capture-surface').CaptureBackground } | null = null
      const outcome = await captureSurface.present({ attachToDraft: false, expandable: false, returnFocus: false, ...(mode === 'scroll' ? { sequenceMode: 'scroll' as const } : {}),
        complete: async (image, source, _engine, background) => { selected = { image, source, background: background ?? 'included' } } })
      return outcome.state === 'sequence' ? outcome : selected
    } })
  const screenCapture = new ScreenCapture({ home: app.getPath('home'), native: getDesktopNativeUiOwner, appActive: () => BrowserWindow.getFocusedWindow() !== null,
    edit: (image, attachToDraft, complete, context) => screenshotEditor.edit(image, attachToDraft, complete, context), present: session => captureSurface.present(session),
    sequence: (mode, selection) => captureSequences.edit(mode, selection),
    reportIssue: reportScreenshotIssue,
    chooseSource: mode => screenshotSources.choose(mode), countdown: seconds => screenshotCountdown.wait(seconds) })
  const globalScreenshot = new GlobalScreenshot({ contents, focusedWindow: () => BrowserWindow.getFocusedWindow(),
    windowForDocument: document => args.workbenchWindows.windowForDocument(document),
    capture: (attachToDraft, background, timing) => screenCapture.capture(attachToDraft, 'selection', {}, background, timing), reportIssue: reportScreenshotIssue,
    remindPending: () => { if (!captureSurface.notice('Finish or cancel this screenshot first')) screenshotEditor.notice('Finish or cancel this screenshot first') } })
  registerNativeDesktopIpc({ capture: (mode, options) => screenCapture.capture(true, mode, options), native: getDesktopNativeUiOwner,
    handle: handleWithEvent,})
  registerMeshMapLocationIpc(handleWithEvent)
  handleWithEvent('ui:openExternal', async (event, rawUrl: string) => {
    await openExternalFromRenderer(event, contents, rawUrl)
  })
  handleWithEvent('ui:nativeBrowserVisibility', (event, scope?: import('../shared/workbench-windows.js').WorkbenchWindowDocument) => {
    return nativeChrome.visibility(scope)
  })
  handleWithEvent('ui:publishNativeOverlays', async (event, regions: NativeOverlayRegion[], scope?: import('../shared/workbench-windows.js').WorkbenchWindowDocument) => {
    return await nativeChrome.update(regions, scope)
  })
  handleWithEvent('ui:listAgentSkills', async (_event, hostId: string, agentSessionId: string) => {
    const { skills } = await callUserRpc('skill.ls', { hostId, agentSessionId })
    return skills
  })
  registerLauncherSkillsIpc({ handle: handleWithEvent, workspaces: () => config.workspaces,
    topicForDirectory: (workspace, path) => args.scratchTopics.readForDirectory(workspace, path),
    preview: input => callUserRpc('skill.preview', input) })
  handleWithEvent('ui:retainInputImage', async (event, input: { session: AgentSessionControl; bytes: Uint8Array; mimeType: string }) => {
    const bytes = Buffer.from(input.bytes)
    const identity = parseFileUploadIdentity({ hostId: input.session.hostId, agentSessionId: input.session.agentSessionId, expectedRun: { runId: input.session.run.runId },
      operationId: mintObjectId(), name: 'image', mimeType: input.mimeType, byteLength: bytes.length, revision: fileUploadRevision(bytes) })
    try {
      const result = parseFileUploadResult(await callUserRpc('file.upload', { ...identity, dataBase64: bytes.toString('base64') }), identity)
      return { upload: identity, observation: result.status === 'uploaded' ? 'confirmed' : 'unavailable' }
    } catch { return { upload: identity, observation: 'unavailable' } }
  })
  handleWithEvent('ui:savePastedImage', async (event, input: { bytes: Uint8Array; extension: string }) => {
    // A CLI Agent reads images from disk, so a paste becomes a file it can open. The renderer supplies
    // bytes only — never a destination — so it cannot aim this write anywhere.
    return (await savePastedImage(app.getPath('home'), input)).path
  })
  handleWithEvent('ui:captureTimelineKeyframe', createTimelineKeyframeCapture(args.window))
  handle('ui:readPastedImage', (path: string) => readPastedImage(app.getPath('home'), path))
  handleWithEvent('ui:revealCrashLog', async (event) => {
    return await requestCrashLogReveal()
  })
  handleWithEvent('ui:notifyAgentAttention', async (event, input: AgentAttentionNotifyInput) => {
    // The renderer decided this deserves attention, which dwell mode to use, and whether the user asked
    // for a sound; main only delivers, and says so honestly when it cannot present in that mode.
    return notifier.notify(input)
  })
  handleWithEvent('ui:setAgentAttentionCount', (event, count: number) => {
    if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('Agent attention count must be a nonnegative safe integer.')
    if (process.platform !== 'darwin' || !app.dock) return false
    app.dock.setBadge(count === 0 ? '' : String(count))
    return true
  })
  handle('ui:zoomInterface', (step: unknown, scope?: import('../shared/workbench-windows.js').WorkbenchWindowDocument) => {
    if (step !== 'in' && step !== 'out' && step !== 'reset') throw new TypeError('Interface zoom needs a step: in, out or reset.')
    stepInterfaceZoom(args.workbenchWindows.windowForDocument(scope).webContents, step)
  })
  handle('providers:list', async (options?: { observation: true }) => {
    if (options === undefined) return await args.runtime.providerCatalog()
    if (!options || options.observation !== true || Object.keys(options).some(key => key !== 'observation')) {
      throw new TypeError('Provider catalog requires an exact observation mode or a catalogue read.')
    }
    return await args.runtime.providerCatalog(options)
  })
  handle('providers:templateCatalog', desktopTemplateProviderCatalog)
  handleWithEvent('hosts:recoveryActivity', async (_event, hostId: string, window: 'launch' | 'hour') => {
    if (window !== 'launch' && window !== 'hour') throw new AgentMuxError('Unknown recovery activity window.', 'INVALID_CONTROL_REQUEST')
    const since = window === 'launch' ? Math.floor(performance.timeOrigin) : Date.now() - 60 * 60 * 1000
    return { since, activity: await callUserRpc('agent.recovery.activity', { hostId, since }) }
  })
  handleWithEvent('providers:forHost', (_event, hostId: string) => callUserRpc('agent.provider.ls', { hostId }))
  handleWithEvent('providers:probe', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'agent.provider.probe'>) =>
    sessionInputOperationResult(() => callUserRpc('agent.provider.probe', input)))
  handleWithEvent('providers:listHookScopes', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'settings.providers.hooks-list'>) =>
    sessionInputOperationResult(() => callUserRpc('settings.providers.hooks-list', input)))
  handleWithEvent('providers:inspectHookScope', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'settings.providers.hooks-inspect'>) =>
    sessionInputOperationResult(() => callUserRpc('settings.providers.hooks-inspect', input)))
  handleWithEvent('providers:updateHookScope', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'settings.providers.hooks-update'>) =>
    sessionInputOperationResult(() => callUserRpc('settings.providers.hooks-update', input)))
  handleWithEvent('providers:inspectHookActivation', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'settings.executors.hooks-inspect'>) =>
    sessionInputOperationResult(() => callUserRpc('settings.executors.hooks-inspect', input)))
  handle('executors:detect', async (executorId: AgentExecutorId, hostId: string) => await refreshSettingsExecutor(executorId, hostId, configOwner, runtimeIncidents ?? args.runtime))
  handle('executors:discover', async (hostId: string, refresh = true) => {
    if (typeof hostId !== 'string' || !hostId.length) throw new TypeError('An exact execution Host ID is required.')
    if (typeof refresh !== 'boolean') throw new TypeError('Executor refresh must be boolean.')
    return await args.runtime.discoverExecutors(hostId, { refresh })
  })
  handleWithEvent('executors:unregister', (_event, input: import('@agentmux/core').AgentMuxRpcParams<'settings.executors.unregister'>) =>
    sessionInputOperationResult(() => callUserRpc('settings.executors.unregister', input)))
  handle('executors:register', async (hostId: string, input: import('@agentmux/core').AgentMuxHostExecutorConfigureInput) => {
    if (typeof hostId !== 'string' || !hostId.length) throw new TypeError('An exact execution Host ID is required.')
    return await args.runtime.configureExecutor(hostId, input)
  })
  handle('sessions:endpointWarnings', () => args.runtime.endpointWarningSnapshot())
  handle('sessions:nameMetadata', (hostId?: string) => {
    if (hostId !== undefined && (typeof hostId !== 'string' || !hostId.length)) throw new TypeError('An exact name metadata Host ID is required.')
    return hostId !== undefined && config.hosts.some(host => host.id === hostId && host.kind === 'ssh')
      ? args.runtime.readRemoteSessionNames(config, hostId) : args.runtime.readSessionNames(config, hostId)
  })
  async function syncRuntimeBindings(hostId?: string) {
    if (hostId !== undefined && (typeof hostId !== 'string' || !hostId.length)) throw new TypeError('An exact Runtime Host ID is required.')
    const preparation = { runtimeBindings: args.runtime.runtimeBindings(hostId) }
    try {
      if (configWithRuntimeBindings(config, preparation) !== config) {
        await configOwner.update(current => {
          preparation.runtimeBindings = args.runtime.runtimeBindings(hostId)
          return configWithRuntimeBindings(current, preparation)
        })
      }
    } catch (error) { args.runtime.reportBindingSaveFailure(preparation, error) }
    return args.runtime.endpointWarningSnapshot(hostId).filter(warning => warning.step === RUNTIME_BINDING_SAVE_STEP)
  }
  handle('sessions:syncRuntimeBindings', syncRuntimeBindings)
  handle('sessions:snapshot', async (hostId?: string) => {
    if (hostId !== undefined && (typeof hostId !== 'string' || !hostId.length)) throw new TypeError('An exact Runtime Host ID is required.')
    const snapshot = await args.runtime.snapshot(config, hostId, () => spatialState.readTerminalRunIds(hostId))
    const runtimeEndpointWarnings = [...new Map([
      ...args.runtime.endpointWarningSnapshot(hostId).map(warning => [JSON.stringify([warning.hostId, warning.step]), warning] as const),
      // A connection that completed during this read does not make an omitted endpoint a full
      // snapshot. Preserve that cut's unverified membership until the ordinary restored resync.
      ...(snapshot.runtimeEndpointWarnings ?? []).filter(warning => warning.step === RUNTIME_MEMBERSHIP_READ_STEP || warning.step === SAVED_TERMINAL_READ_STEP ||
        (warning.scope !== 'observation' && warning.availability !== 'connected'))
        .map(warning => [JSON.stringify([warning.hostId, warning.step]), warning] as const)
    ]).values()]
    return sessionSnapshotPayload({ ...snapshot, runtimeEndpointWarnings, appIconIssue: appBrandIcon.issue },
      args.environmentWarning?.(), app.getPath('home'))
  })
  handle('sessions:nativeSessions', async (input: import('../shared/contracts.js').NativeAgentSessionsInput) => args.runtime.nativeAgentSessions(input, config))
  handle('sessions:nativeHistoryPage', async (input: import('../shared/contracts.js').NativeAgentHistoryInput) => args.runtime.nativeAgentHistory(input, config))
  handle('sessions:nativeHistoryResource', async (input: import('../shared/contracts.js').NativeAgentHistoryResourceInput) => args.runtime.nativeAgentHistoryResource(input, config))
  handleWithEvent('sessions:launchAgent', async (event, input: AgentLaunchInput, goalPmo?: GoalPmoIntent) => sessionAgentLaunchResult(input, async () => {
    let capturedLauncher: Awaited<ReturnType<typeof captureGoalDiscussionLauncherLaunch>> = null
    try {
      capturedLauncher = await captureGoalDiscussionLauncherLaunch(input, { spatial: spatialState, workspaces: config.workspaces })
      if (goalPmo) {
        await pmoGoal(goalPmo)
        if (goalPmo.creationOperationId !== undefined && input.createOperationId !== await goalPmoOperation(goalPmo, 'create')) throw new AgentMuxError('The original PMO creation operation changed.', 'CONTROL_REQUEST_CONFLICT')
      }
    } catch (error) {
      // This local sender check runs before entering Runtime or any launch dispatch.
      throw Object.assign(error instanceof Error ? error : new Error(String(error)),
        { controlFailure: { disposition: 'not_applied', confirmedInputBytes: null } })
    }
    const spatialIntent = launcherCreationSpatialIntent(input, config.workspaces)
    const result = spatialIntent ? await args.runtime.launchAgent(input, config, spatialIntent, executionBindings) : await args.runtime.launchAgent(input, config, undefined, executionBindings)
    try {
      const issue = await confirmGoalDiscussionLauncherLaunch(capturedLauncher, result, { spatial: spatialState, agent: originalDiscussionAgent })
      if (issue) result.placementIssue = { scope: 'goal-discussion', message: issue }
    }
    catch (error) { result.placementIssue = { scope: 'goal-discussion', message: 'The original discussion binding is unconfirmed: ' + (error instanceof Error ? error.message : String(error)) } }
    const position = await attachLauncherAgentPosition(input, result, capturedLauncher, config.workspaces, spatialState)
    if (position) result.placementIssue = { scope: 'launcher-position', message: position }
    if (!result.placementIssue) delete result.placementIssue
    const creation = result.creation
    if (goalPmo && creation && result.created.agentSessionId === input.agentSessionId && creation.createOperationId === input.createOperationId && creation.initialPrompt === 'confirmed') {
      try {
        if (!creation.createdRun) throw new AgentMuxError('The original PMO creation Run is unconfirmed. Its Goal and source operation are retained.', 'CONTROL_UNAVAILABLE')
        await confirmPmoParticipation(goalPmo, { ...result.created, run: creation.createdRun }, creation.createOperationId, 'creation-input')
      }
      catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { agentSessionId: result.created.agentSessionId, createOperationId: creation.createOperationId, controlFailure: { disposition: 'unknown', confirmedInputBytes: null } }) }
    }
    if (!event.sender.isDestroyed()) return result
    // The observer disappearing does not authorize stopping an already-created Agent.
    // Its durable Session and operation remain queryable when the caller reconnects.
    throw Object.assign(new Error('The Agent was created, but its Desktop View disappeared before receiving the receipt. Inspect the original operation without relaunching.'),
      { code: 'CONTROL_OWNER_LOST', agentSessionId: result.created.agentSessionId, createOperationId: result.creation?.createOperationId,
        controlFailure: { disposition: 'unknown', confirmedInputBytes: null } })
  }))
  handle('sessions:launchTerminal', async (input: TerminalLaunchInput) => sessionLaunchResult(() => args.runtime.launchTerminal(input, config)))
  handle('sessions:timeline', async (session: import('../shared/contracts.js').SessionHistoryReference) => await args.runtime.sessionTimeline(session))
  handle('sessions:timelineObservations', (sources: readonly import('../shared/contracts.js').SessionHistoryReference[]) =>
    args.runtime.sessionTimelineObservations(sources))
  handleWithEvent('sessions:timelineBodyDemand', (event, input: Parameters<RuntimeController['timelineBodyDemand']>[1]) =>
    args.runtime.timelineBodyDemand(event.sender, input))
  handle('sessions:dispatches', (session: import('../shared/contracts.js').SessionHistoryReference, options?: import('../shared/contracts.js').SessionDispatchPageOptions) => args.runtime.sessionDispatches(session, options))
  handle('sessions:dispatch', (session: import('../shared/contracts.js').SessionHistoryReference, sourceMessageId: string) => args.runtime.sessionDispatch(session, sourceMessageId))
  handleWithEvent('sessions:messages', async (event, session: import('../shared/contracts.js').SessionHistoryReference, options: import('../shared/contracts.js').SessionMessagePageOptions) => {
    return await args.runtime.sessionMessages(session, options)
  })
  handleWithEvent('sessions:message', async (event, session: import('../shared/contracts.js').SessionHistoryReference, messageId: string, notificationId?: string) => {
    return await args.runtime.sessionMessage(session, messageId, notificationId)
  })
  handleWithEvent('sessions:approveOutboxMessage', async (event, session: import('../shared/contracts.js').SessionHistoryReference, original: Parameters<typeof approveOriginalOutbox>[1]) =>
    approveOriginalOutbox(session, original, {
      hosts: () => config.hosts,
      call: args.runtime.callOriginalCore.bind(args.runtime),
      record: args.runtime.recordOutboxInbox.bind(args.runtime),
      confirm: async review => {
        if (event.sender.isDestroyed()) return false
        const answer = await dialog.showMessageBox(args.window, {
          type: 'question', message: `Allow this message into the inbox on ${review.host}?`,
          detail: `Agent ${review.sender} → ${review.recipient}\n\nSender key: ${review.sourceFingerprint}\nRecipient key: ${review.targetFingerprint}\n\nThis approval saves only the original message to the recipient’s inbox. It does not notify the Agent or grant future access.`,
          buttons: ['Cancel', 'Allow this message'], cancelId: 0, defaultId: 0
        })
        return answer.response === 1 && !event.sender.isDestroyed()
      }
    }))
  handleWithEvent('sessions:notifyMessage', async (event, session: import('../shared/contracts.js').SessionHistoryReference, messageId: string, operationId: string) => {
    return await args.runtime.notifySessionMessage(session, messageId, operationId)
  })
  handleWithEvent('sessions:inspectMessageNotification', async (event, session: import('../shared/contracts.js').SessionHistoryReference, messageId: string, operationId: string) => {
    return await args.runtime.inspectSessionMessageNotification(session, messageId, operationId)
  })
  handleWithEvent('sessions:messageEvents', async (event, session: import('../shared/contracts.js').SessionHistoryReference, options?: import('../shared/contracts.js').SessionMessageEventsOptions) => {
    return await args.runtime.sessionMessageEvents(session, options)
  })
  handleWithEvent('sessions:spawns', async (event, session: import('../shared/contracts.js').SessionHistoryReference, options: import('../shared/contracts.js').SessionSpawnPageOptions) => {
    return await args.runtime.sessionSpawns(session, options)
  })
  handle('sessions:creation', async (hostId: string, agentSessionId: string) => await args.runtime.agentCreation(hostId, agentSessionId))
  registerAgentTakeoverIpc({ handleWithEvent, call: callUserRpc, runtime: args.runtime })
  handleWithEvent('sessions:continueCreation', async (event, input: import('@agentmux/core').AgentMuxCreationContinueParams) => {
    return await args.runtime.continueAgentCreation(input)
  })
  handle('sessions:resolveCreationSessionId', async (hostId: string, createOperationId: string) => args.runtime.resolveCreationSessionId(hostId, createOperationId))
  handle('sessions:historySource', async (reference: import('../shared/contracts.js').SessionHistorySourceReference) => args.runtime.sessionHistorySource(reference))
  handle('sessions:historySources', async (options?: import('../shared/contracts.js').SessionHistorySourcesRequest) => {
    if (options === undefined) return await args.runtime.sessionHistorySources()
    if (!options || options.observation !== true || Object.keys(options).some(key => !['observation', 'hostId', 'page', 'afterAgentSessionId', 'checkOriginalSession'].includes(key)) ||
      options.page !== undefined && options.page !== true ||
      options.checkOriginalSession !== undefined && (options.checkOriginalSession !== true || options.page !== true) ||
      options.afterAgentSessionId !== undefined && (options.page !== true || options.hostId === undefined ||
        typeof options.afterAgentSessionId !== 'string' || !options.afterAgentSessionId || /[\0\r\n]/u.test(options.afterAgentSessionId)) ||
      (options.hostId !== undefined && (typeof options.hostId !== 'string' || !options.hostId.trim() || /[\0\r\n]/u.test(options.hostId)))) {
      throw new TypeError('History sources require an exact observation mode or a complete catalogue read.')
    }
    return await args.runtime.sessionHistorySources(options)
  })
  const historyReads = new SessionHistoryReadOwners()
  handleWithEvent('sessions:historyPage', (event, session: import('../shared/contracts.js').SessionHistoryReference, options?: SessionHistoryPageOptions) =>
    historyReads.read(event.sender, mintObjectId(), signal => args.runtime.sessionHistoryPage(session, options, config, signal)))
  const searchReads = registerSearchIpc({ handle: handleWithEvent,
    query: (input, signal) => callUserRpc('app.search', input, { signal }) })
  handleWithEvent('sessions:readHistory', (event, token: string, reference: import('../shared/contracts.js').SessionHistoryReference,
    options: Omit<import('@agentmux/core').AgentSessionHistoryReadInput, 'hostId' | 'agentSessionId'>) => {
    return sessionInputOperationResult(() => historyReads.read(event.sender, token, signal => args.runtime.readSessionHistory(reference, options, signal)))
  })
  handleWithEvent('sessions:readUsage', (event, token: string, reference: import('../shared/contracts.js').SessionHistoryReference,
    options: Pick<import('@agentmux/core').AgentSessionUsageInput, 'cursor' | 'limit'>) => {
    return sessionInputOperationResult(() => historyReads.read(event.sender, token, signal => args.runtime.readSessionUsage(reference, options, signal)))
  })
  handleWithEvent('sessions:inspectRecord', (event, token: string, reference: import('../shared/contracts.js').SessionHistoryReference,
    options: Pick<import('@agentmux/core').AgentSessionRecordInput, 'operationId'>) => {
    return sessionInputOperationResult(() => historyReads.read(event.sender, token, signal =>
      callUserRpc('agent.history.record.inspect', { ...options, ...reference }, { signal })))
  })
  handleWithEvent('sessions:deleteRecord', (event, token: string, reference: import('../shared/contracts.js').SessionHistoryReference,
    options: Omit<import('@agentmux/core').AgentSessionRecordDeleteInput, 'hostId' | 'agentSessionId'>) => {
    return sessionInputOperationResult(() => historyReads.read(event.sender, token, signal =>
      callUserRpc('agent.history.record.delete', { ...options, ...reference }, { signal })))
  })
  handleWithEvent('sessions:cancelHistoryRead', (event, token: string) => {
    historyReads.cancel(event.sender.id, token)
  })
  handle('sessions:historyResource', async (session: import('../shared/contracts.js').SessionHistoryReference, input: import('@agentmux/core').AgentSessionHistoryResourceRequest) =>
    args.runtime.sessionHistoryResource(session, input, config))
  const historyObservations = new SessionHistoryObservationOwners((reference, listener, signal) =>
    args.runtime.observeSessionHistory(reference, listener, config, signal))
  handleWithEvent('sessions:observeHistory', async (event, token: string, session: import('../shared/contracts.js').SessionHistoryReference) => {
    return await historyObservations.acquire(event.sender, token, session, observation => {
      if (!event.sender.isDestroyed()) event.sender.send(SESSION_HISTORY_OBSERVATION_CHANNEL, { token, observation })
    })
  })
  handleWithEvent('sessions:releaseHistoryObservation', (event, token: string) => {
    historyObservations.release(event.sender.id, token)
  })
  handleWithEvent('sessions:setTerminalEventDemand', (event, hostId: string, runId: string, active: boolean) => {
    args.runtime.setTerminalEventDemand(event.sender, hostId, runId, active)
  })
  handleWithEvent('sessions:attach', async (event, session: SessionControl, afterSequence: number = 0, reading?: unknown) => sessionObservationResult(async () => {
    const result = await args.runtime.attachSession(event.sender.id, session, afterSequence, config, undefined, reading)
    if (!event.sender.isDestroyed()) return result
    await args.runtime.detachSession(event.sender.id, result.attachmentId)
    throw new Error('The Desktop View disappeared before its Session Attachment was delivered.')
  }))
  handleWithEvent('sessions:replay', async (event, attachmentId: string, afterByte: number, throughByte?: number) => sessionObservationResult(async () => (
    args.runtime.readSessionReplay(event.sender.id, attachmentId, afterByte, throughByte)
  )))
  handleWithEvent('sessions:refreshAttachment', async (event, session: SessionControl, attachmentId: string | null, afterByte: number, reading?: unknown) => sessionObservationResult(async () => {
    const result = await args.runtime.refreshSessionAttachment(event.sender.id, session, attachmentId, afterByte, config, reading)
    if (!event.sender.isDestroyed()) return result
    if (attachmentId === null) await args.runtime.detachSession(event.sender.id, result.attachmentId)
    throw new Error('The Desktop View disappeared before its observation refresh was delivered.')
  }))
  handleWithEvent('sessions:detach', async (event, attachmentId: string) => {
    await args.runtime.detachSession(event.sender.id, attachmentId)
  })
  handleWithEvent('schedule:timeline', async (_event, input: import('@agentmux/core').ScheduleParamsMap['schedule.timeline']) =>
    callUserRpc('schedule.timeline', input))
  handleWithEvent('schedule:catalog', async () => callUserRpc('schedule.catalog', {}))
  handleWithEvent('schedule:readResult', async (_event, input: import('@agentmux/core').ScheduleParamsMap['schedule.result.read']) =>
    callUserRpc('schedule.result.read', input))
  handleWithEvent('schedule:subscribe', async (_event, input: import('@agentmux/core').ScheduleParamsMap['schedule.subscribe']) =>
    ipcResult(() => callUserRpc('schedule.subscribe', input)))
  handleWithEvent('schedule:list', async (event, input: import('@agentmux/core').ScheduleParamsMap['schedule.list']) => {
    return callUserRpc('schedule.list', input)
  })
  handleWithEvent('schedule:history', async (event, input: import('@agentmux/core').ScheduleParamsMap['schedule.history']) => {
    return callUserRpc('schedule.history', input)
  })
  handleWithEvent('schedule:inspect', async (_event, input: import('@agentmux/core').ScheduleParamsMap['schedule.inspect'],
    owner?: string | import('../shared/contracts').AutomationConnection) => {
    if (owner === undefined) return callUserRpc('schedule.inspect', input)
    if (typeof owner === 'string') return args.runtime.callOriginalCore(owner, 'schedule.inspect', input, { transport: 'unix' })
    const hostId = owner.host.id
    const runtimeFence = await automationRuntimeFence(args.runtime.callOriginalCore.bind(args.runtime), hostId, owner,
      (id, host) => args.runtime.automationOwner(id, host))
    return args.runtime.callOriginalCore(hostId, 'schedule.inspect', input, { transport: 'unix', runtimeFence })
  })
  handleWithEvent('schedule:create', async (_event, input: import('@agentmux/core').ScheduleParamsMap['schedule.create']) =>
    ipcResult(() => callUserRpc('schedule.create', input)))
  handleWithEvent('schedule:editOccurrence', async (_event, input: import('@agentmux/core').ScheduleParamsMap['schedule.occurrence.edit']) =>
    ipcResult(() => callUserRpc('schedule.occurrence.edit', input)))
  handleWithEvent('schedule:pause', async (_event, input: import('@agentmux/core').ScheduleParamsMap['schedule.pause']) =>
    ipcResult(() => callUserRpc('schedule.pause', input)))
  handleWithEvent('schedule:resume', async (_event, input: import('@agentmux/core').ScheduleParamsMap['schedule.resume'], ownerHostId?: string) =>
    ipcResult(() => ownerHostId === undefined ? callUserRpc('schedule.resume', input)
      : args.runtime.callOriginalCore(ownerHostId, 'schedule.resume', input, { transport: 'unix' })))
  handleWithEvent('schedule:cancel', async (_event, input: import('@agentmux/core').ScheduleParamsMap['schedule.cancel']) =>
    ipcResult(() => callUserRpc('schedule.cancel', input)))
  handleWithEvent('continuousProgress:list', async (event, target: ContinuousProgressTarget, operationId?: string) => {
    return callUserRpc('agent.progress.list', { target, ...(operationId === undefined ? {} : { operationId }) })
  })
  handleWithEvent('continuousProgress:goals', async (event, goalId: string) => {
    return (await callUserRpc('goal.inspect', { goalId })).goalContinuations
  })
  handleWithEvent('continuousProgress:goalAction', async (event, goalId: string, loopId: string, action: 'pause' | 'resume' | 'stop' | 'check', expectedRevision: number, operationId: string) => {
    return (await callUserRpc('goal.continuation-action', { goalId, loopId, action, expectedRevision, operationId })).continuation
  })
  // One signal per typing burst lets an unclaimed automatic input yield without delaying a key.
  // An explicit progress change ends the burst so the next key can yield its resulting check.
  const TYPING_BURST_GAP_MS = 2_000
  const typingBursts = new Map<string, number>()
  const endInputBursts = (target: { hostId: string; agentSessionId: string }): void => {
    for (const key of [...typingBursts.keys()]) {
      const [hostId, agentSessionId] = JSON.parse(key) as [string, string, string]
      if (hostId === target.hostId && agentSessionId === target.agentSessionId) typingBursts.delete(key)
    }
  }
  handleWithEvent('continuousProgress:create', async (event, raw: unknown) => {
    const input = parseAgentProgressParams('agent.progress.create', raw)
    endInputBursts(input.target)
    return callUserRpc('agent.progress.create', input)
  })
  handleWithEvent('continuousProgress:action', async (event, target: ContinuousProgressTarget, loopId: string, action: 'pause' | 'resume' | 'stop' | 'check', expectedLoop: import('@agentmux/core').ContinuousProgressLoop, operationId: string) => {
    endInputBursts(target)
    return callUserRpc('agent.progress.action', { target, loopId, action, expectedLoop, operationId })
  })
  handleWithEvent('continuousProgress:update', async (event, input: import('../shared/continuous-progress').ProgressUpdateRequest): Promise<import('../shared/continuous-progress').ProgressUpdateResult> => {
    endInputBursts(input.target)
    try { return { ok: true, result: await callUserRpc('agent.progress.update', input) } }
    catch (error) {
      return { ok: false, error: { ...(error instanceof AgentMuxError ? { code: error.code } : {}), message: error instanceof Error ? error.message : String(error) } }
    }
  })
  const signalManualInput = async (control: AgentSessionControl) => {
    const context = { principal: { kind: 'user' as const, id: 'local-user:' + (process.getuid?.() ?? 'current') } }
    const owner = (await args.runtime.callOriginalCore(control.hostId, 'runtime.owner.identity', {}, context)).owner
    const target = { agentSessionId: control.agentSessionId, expectedRun: control.run, ownerInstanceId: owner.ownerInstanceId, operationId: mintObjectId() }
    const outcome = await args.runtime.callOriginalCore(control.hostId, 'agent.automation.pause', target, context)
    if (outcome.receipt?.status !== 'confirmed') throw new AgentMuxError('The original automatic input yield is unconfirmed. Keep operation ' + target.operationId + ' on owner ' + target.ownerInstanceId + '; manual input remains available.', 'CONTROL_UNAVAILABLE')
  }
  const signalManualInputWithoutWaiting = (session: SessionControl): void => {
    if (session.kind === 'agent') void signalManualInput(session).catch(error => console.warn('Original automatic input yield is unconfirmed; manual input remains available:', error))
  }
  const signalTypingBurst = (session: SessionControl): void => {
    if (session.kind !== 'agent') return
    const key = JSON.stringify([session.hostId, session.agentSessionId, session.run.runId]), now = Date.now()
    const lastInputAt = typingBursts.get(key)
    typingBursts.set(key, now)
    if (lastInputAt === undefined || now - lastInputAt >= TYPING_BURST_GAP_MS) signalManualInputWithoutWaiting(session)
  }
  handleWithEvent('sessions:inputOccupation', async (event, control: AgentSessionControl) => {
    await signalManualInput(control)
  })
  handleWithEvent('sessions:write', async (event, session: SessionControl, data: AgentMuxRunInputData, source: AgentMuxAgentWriteInput['source'], observation?: import('@agentmux/core/control').InputObservationReference): Promise<SessionInputWriteResult> => {
    const mouseReport = source === 'user' && isTerminalMouseReportPayload(data)
    if (source === 'user' && data.length > 0 && !mouseReport) signalTypingBurst(session)
    return await sessionInputWriteResult(() => args.runtime.write(session, data, source, readInputObservation(observation) ?? undefined,
      inputSender(event), mouseReport))
  })
  handleWithEvent('sessions:paste', async (event, session: SessionControl, text: string, terminalData: string, observation?: import('@agentmux/core/control').InputObservationReference): Promise<SessionInputWriteResult> => {
    if (text.length > 0) signalManualInputWithoutWaiting(session)
    return await sessionInputWriteResult(() => args.runtime.paste(session, text, terminalData, readInputObservation(observation) ?? undefined,
      inputSender(event)))
  })
  handleWithEvent('sessions:recordDeliveryFailure', async (event, input: DeliveryAttempt) => {
    const record = parseDeliveryAttempt(input)
    if (record.source !== 'client' || record.observation !== undefined || record.reporter !== undefined) {
      throw new AgentMuxError('Client reports cannot author Core Input or authenticated identity.', 'CONTROL_PERMISSION_DENIED')
    }
    return await deliveryAttempts.store.record({ ...record,
      reporter: { kind: 'user', id: `local-user:${process.getuid?.() ?? 'current'}`, receivedAt: Date.now(), routeHostId: deliveryAttempts.hostId } })
  })
  handleWithEvent('sessions:submitPrompt', async (
    event,
    session: AgentSessionControl,
    prompt: string,
    operationId: string,
    condition: import('@agentmux/core').AgentPromptInputBinding,
    inputChoice?: Parameters<import('../shared/contracts.js').AgentMuxDesktopApi['sessions']['submitPrompt']>[4],
    authorHuman?: boolean,
    agentMuxNote?: string,
    sourceChannel?: Parameters<RuntimeController['submitPrompt']>[8],
    goalContinuation?: { goalId: string; loopId: string },
    goalPmo?: GoalPmoIntent,
    goalDispatch?: GoalDispatchReference,
    inputContextCapture?: import('@agentmux/core/agent-input-context-capture').AgentInputContextCaptureReference,
    inputImages?: readonly import('@agentmux/core').AgentInputImageReference[]
  ): Promise<SessionInputWriteResult> => sessionInputWriteResult(async () => {
    const { resumeOriginalSave, ...submitChoice } = inputChoice ?? {}
    const choice = inputChoice && submitChoice
    let effectiveAuthorHuman = false
    let submission: Awaited<ReturnType<RuntimeController['submitPrompt']>> = undefined
    if ('admissionIntent' in condition) {
      if (goalContinuation || goalPmo || goalDispatch) throw new AgentMuxError('The original Goal input cannot become a new manual message.', 'CONTROL_REQUEST_CONFLICT')
      // The live producer already requested manual input priority for this click.
      // Resume only the original save; this option never grants input.
      if (resumeOriginalSave !== true) signalManualInputWithoutWaiting(session)
      return await args.runtime.submitPrompt(session, prompt, operationId, condition, undefined, choice, authorHuman, agentMuxNote, sourceChannel, inputContextCapture, inputImages, authorHuman === true ? preparePublicUserProfile(config.profile) : undefined)
    }
    if (goalPmo) {
      await pmoGoal(goalPmo)
      if (goalPmo.creationOperationId !== undefined && operationId !== await goalPmoOperation(goalPmo, 'discussion')) throw new AgentMuxError('The original PMO discussion operation changed.', 'CONTROL_REQUEST_CONFLICT')
    }
    if (authorHuman === true) {
      effectiveAuthorHuman = true
    }
    if (goalPmo || goalDispatch || goalContinuation) {
      const goalId = goalPmo?.goalId ?? goalDispatch?.goalId ?? goalContinuation!.goalId
      const original = await args.runtime.inspectGoalAttention({ hostId: session.hostId, supervisorAgentSessionId: session.agentSessionId,
        supervisorRunId: session.run.runId, operationId })
      agentMuxNote = goalRoleInputNote(agentMuxNote, { role: goalPmo ? 'manager' : 'executor', goalId,
        agentSessionId: session.agentSessionId, runId: session.run.runId, source: { kind: goalPmo ? 'goal-discussion' : goalContinuation ? 'goal-native-continuation' : 'goal-start', operationId } }, original)
    }
    if (goalDispatch || goalContinuation) {
      const goalId = goalDispatch?.goalId ?? goalContinuation!.goalId
      if (goalPmo || goalDispatch && goalDispatch.operationId !== operationId) throw new AgentMuxError('The original Goal Start operation changed.', 'CONTROL_REQUEST_CONFLICT')
      const goal = await callUserRpc('goal.inspect', { goalId })
      const loop = goalContinuation ? goal.goalContinuations.find(loop => loop.loopId === goalContinuation.loopId) : undefined
      if (goalContinuation && (!loop || loop.creationOperationId !== operationId || loop.initialDelivery?.prompt !== prompt || loop.hostId !== session.hostId || loop.agentSessionId !== session.agentSessionId || loop.initialDelivery.condition.expectedRun.runId !== session.run.runId)) throw new AgentMuxError('The original Goal input or target is unconfirmed. Inspect its retained Host request.', 'CONTROL_REQUEST_CONFLICT')
      await executeGoal({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, operation: 'demand.start', requestId: operationId, demandId: goalId, sessionId: session.agentSessionId,
        ...(goalDispatch ? goalDispatch.inputEpoch === undefined ? {} : { inputEpoch: goalDispatch.inputEpoch }
          : condition.inputEpoch === undefined ? {} : { inputEpoch: condition.inputEpoch }),
        ...(loop?.taskSource?.kind === 'goal' ? { continuation: { intervalMs: loop.intervalMs, alignmentRevision: loop.taskSource.alignmentRevision } } : {}) })
    } else {
      signalManualInputWithoutWaiting(session)
      submission = await args.runtime.submitPrompt(session, prompt, operationId, condition, undefined, choice, effectiveAuthorHuman, agentMuxNote, sourceChannel, inputContextCapture, inputImages, effectiveAuthorHuman ? preparePublicUserProfile(config.profile) : undefined)
    }
    if (goalPmo) {
      const original = await args.runtime.agentCreation(session.hostId, session.agentSessionId)
      if (original.agentSessionId !== session.agentSessionId) throw new AgentMuxError('The confirmed PMO recipient changed.', 'CONTROL_REQUEST_CONFLICT')
      await confirmPmoParticipation(goalPmo, session, operationId, 'prompt-input')
    }
    return submission
  }))
  handleWithEvent('sessions:replyQuestion', async (event, session: AgentSessionControl,
    input: import('../shared/contracts.js').SessionQuestionReplyInput) => {
    return await args.runtime.replyQuestion(session, input, config)
  })
  handleWithEvent('sessions:inputMailbox', async (event, session: import('../shared/contracts.js').SessionHistoryReference,
    options?: Omit<import('@agentmux/core/agent-input-mailbox').AgentInputMailboxRead, 'agentSessionId'>) => {
    return await args.runtime.inputMailbox(session, options)
  })
  handleWithEvent('sessions:inspectMoteInput', async (event, session: import('../shared/contracts.js').SessionHistoryReference, observationId: string) => {
    return await args.runtime.inspectMoteInput(session,observationId)
  })
  handleWithEvent('sessions:inspectInput', async (event, session: AgentSessionControl, key: import('@agentmux/core').AgentPromptInputKey, inspectNativeAdoption?: true) => sessionInputOperationResult(async () => {
    return await args.runtime.inspectInput(session, key, inspectNativeAdoption)
  }))
  handleWithEvent('sessions:inspectSubmission', async (event, session: AgentSessionControl, key: import('@agentmux/core').AgentPromptInputKey) => sessionInputOperationResult(async () => {
    return await args.runtime.inspectSubmission(session, key)
  }))
  handleWithEvent('sessions:stopInputWaiting', async (event, session: AgentSessionControl, ref: import('@agentmux/core').AgentInputWaitRef, cancelOperationId: string) => sessionInputOperationResult(async () => {
    return await args.runtime.stopInputWaiting(session, ref, cancelOperationId)
  }))
  handleWithEvent('sessions:rejoinInputWaiting', async (event, session: AgentSessionControl, ref: import('@agentmux/core').AgentInputWaitRef, scope?: 'wake-only') => sessionInputOperationResult(async () => {
    return await args.runtime.rejoinInputWaiting(session, ref, scope)
  }))
  handleWithEvent('sessions:respondInteraction', async (
    event,
    session: AgentSessionControl,
    response: AgentMuxInteractionResponse,
    intent: import('@agentmux/core').AgentMuxInteractionOperationIntent & {moteSource?:import('@agentmux/core').AgentInputMoteSource}
  ) => {
    return await args.runtime.respondInteraction(session, response, intent)
  })
  handle('sessions:inspectInteraction', async (session: AgentSessionControl, operationId: string) => await args.runtime.inspectInteraction(session, operationId))
  handle('sessions:inspectInformation', async (session: AgentSessionControl) => await args.runtime.inspectInformation(session))
  handle('sessions:inspectConfiguration', async (session: AgentSessionControl, operationId?: string) => await args.runtime.inspectConfiguration(session, operationId))
  handle('sessions:setConfiguration', async (session: AgentSessionControl, request: import('@agentmux/core').AgentConfigurationSet) =>
    sessionInputOperationResult(() => args.runtime.setConfiguration(session, request)))
  handle('sessions:setPosture', async (session: AgentSessionControl, choice: import('@agentmux/core').PostureChoice, operationId: string, action: 'apply' | 'inspect') =>
    await args.runtime.setPosture(session, choice, operationId, action))
  handle('sessions:confirmNativeSession', async (session: AgentSessionControl, input: import('@agentmux/core').AgentMuxNativeSessionConfirmationInput) => (
    args.runtime.confirmNativeSession(session, input)
  ))
  handle('sessions:reconcile-reopen', async (reference: import('../shared/contracts.js').SessionHistoryReference, expectedRetiredAt: number, operationId: string) =>
    sessionReopenResult(() => args.runtime.reconcileRetiredSession(reference, expectedRetiredAt, operationId, config)))
  handle('sessions:reopen', async (reference: import('../shared/contracts.js').SessionHistoryReference, expectedRetiredAt: number, operationId: string) =>
    sessionReopenResult(() => args.runtime.reopenRetiredSession(reference, expectedRetiredAt, operationId, config)))
  handleWithEvent('sessions:resume', async (event, session: AgentSessionControl, prompt: string, operationId: string, agentMuxNote?: string, inputEpoch?: string) => {
    return await args.runtime.resumeSession(session, prompt, operationId, config, agentMuxNote, inputEpoch)
  })
  handle('sessions:interrupt', async (session: SessionControl) => { signalManualInputWithoutWaiting(session); await args.runtime.interrupt(session) })
  handleWithEvent('sessions:resize', async (event, attachmentId: string, cols: number, rows: number) => (
    await args.runtime.resizeSessionAttachment(event.sender.id, attachmentId, cols, rows)
  ))
  handle('sessions:observeStorage', async (session: SessionControl) => await args.runtime.observeStorage(session))
  handle('sessions:readInputEpoch', (hostId: string) => args.runtime.readInputEpoch(hostId))
  handle('sessions:controlContinuity', async (hostId: string, input: import('@agentmux/core/agent-session-recovery').AgentMuxContinuityControlInput) => await sessionObservationResult(() => args.runtime.controlContinuity(hostId, input)))
  handle('sessions:refresh', async (session: SessionControl) => await args.runtime.refresh(session, config))
  handleWithEvent('sessions:recover', async (event, session: SessionControl, workspacePath?: string, operationId?: string, request?: SessionRecoveryRequest) => { return await sessionRecoveryOperationResult(() => args.runtime.recoverSession(session, config, workspacePath, operationId, request)) })
  handleWithEvent('sessions:restart', async (event, session: AgentSessionControl, operationId: string, observeOnly?: boolean) => {
    if (!observeOnly) signalManualInputWithoutWaiting(session)
    return await sessionObservationResult(() => args.runtime.restartSession(session, config, operationId, observeOnly))
  })
  handle('sessions:stop', async (session: SessionControl, operationId?: string) => {
    signalManualInputWithoutWaiting(session)
    return await sessionStopReply(() => args.runtime.stopSession(session, operationId))
  })
  handle('sessions:inspectStop', async (session: AgentSessionControl, operationId?: string) =>
    await sessionObservationResult(() => args.runtime.inspectSessionStop(session, operationId)))
  handle('browser:choosePageMenu', (id: string, input: BrowserPageMenuChoice) => pageMenus.choose(id, input))
  handle('browser:forgetAppLinkScheme', async (scheme: string, expected: AppLinkSchemeChoice) => {
    if (!APP_LINK_SCHEME_CHOICES.includes(expected)) {
      throw Object.assign(new Error('The displayed app-link choice is required.'), { code: 'INVALID_SETTING_VALUE' })
    }
    await forgetBrowserAppLink(configOwner, scheme, expected)
  })
  handleWithEvent('browser:listRetainedUploads', async event => {
    return await browserUploads.retained()
  })
  handleWithEvent('browser:discardRetainedUpload', async (event, selectionId: string, scope?: import('../shared/workbench-windows.js').WorkbenchWindowDocument) => {
    const parent = args.workbenchWindows.windowForDocument(scope)
    return await browserUploads.confirmDiscardSelection(selectionId, async selection => {
      if (parent.isDestroyed()) return false
      const answer = await dialog.showMessageBox(parent, { type: 'warning', title: 'Discard selected files?',
        message: '原页面后续上传将不可读，先完成或取消上传',
        detail: `${selection.files.join(', ') || 'Unknown document selection'}\n${selection.byteLength} bytes will be removed. Other pages and selections are kept.`,
        buttons: ['Keep files', 'Discard files'], defaultId: 0, cancelId: 0, noLink: true })
      return !parent.isDestroyed() && answer.response === 1
    })
  })
  handle('browser:listTargets', readBrowserTargets)
  handleWithEvent('browser:createExternalPairing', async (event, workspaceId: string) => {
    workspace(config, workspaceId)
    return await externalBridge.createPairing(workspaceId)
  })
  handleWithEvent('browser:revealExternalExtension', async event => {
    const directory = join(app.getAppPath(), 'browser-extension')
    const error = await shell.openPath(directory)
    if (error) throw new Error(`The Browser extension folder could not be opened: ${error}`)
  })
  handleWithEvent('browser:stopSharingExternal', (event, id: string) => {
    externalBridge.stopSharing(id)
  })
  handle('browser:create', async (id: string, url: string, workspaceId: unknown, rememberedProfileId?: string, mode?: import('@agentmux/core').AgentMuxBrowserMode, viewport?: BrowserViewport, capsuleId?: string, capsuleOpenOperationId?: string) => {
    const verifiedWorkspaceId = verifiedBrowserWorkspace(config.workspaces, workspaceId)
    if (capsuleId !== undefined) {
      if (mode === 'private' || rememberedProfileId !== undefined) throw new Error('A Capsule retains its original isolated storage.')
      let address = url
      const target = /^amux:/iu.test(url) ? parseAmuxObjectLink(url) : undefined
      let remote: Awaited<ReturnType<typeof remoteCapsules.document>>
      if (target?.kind === 'host' && target.resource?.kind === 'capsule' && target.resource.capsuleId === capsuleId) {
        const { node, objectLink } = await locateObjectLinkHost(target, input => callUserRpc('node.locate', input))
        remote = node.hostId === 'local' ? null
          : await remoteCapsules.acquireDocument({ hostId: node.hostId, runtimeId: node.publication.node.runtimeId }, capsuleId, objectLink)
        address = remote ? remote.capsuleOrigin + '/' : formatAmuxObjectLink(target.resource)
      } else remote = await remoteCapsules.document(address, capsuleId)
      if (remote) {
        return await browsers.create(id, address, verifiedWorkspaceId, undefined, 'normal', viewport, {
          ...remote, agent: null, ...(capsuleOpenOperationId ? { capsuleOpenOperationIds: [capsuleOpenOperationId] } : {}) })
      }
      return await createCapsuleBrowserDocument({ inspect: capsuleId => capsuleClient.call('capsule.inspect', { capsuleId }), browsers },
        { id, url: address, workspaceId: verifiedWorkspaceId, rememberedProfileId, mode, viewport, capsuleId, operationId: capsuleOpenOperationId })
    }
    if (capsuleOpenOperationId !== undefined) throw new Error('A Capsule open operation requires its original page identity.')
    if (mode !== 'private') await browserProfiles.initialize()
    return await browsers.create(id, url, verifiedWorkspaceId, rememberedProfileId, mode, viewport)
  })
  handle('browser:navigate', async (id: string, url: string) => { await ensureBrowser(id); await browsers.navigate(id, url) })
  handle('browser:back', async (id: string) => { await ensureBrowser(id); await browsers.back(id) })
  handle('browser:forward', async (id: string) => { await ensureBrowser(id); await browsers.forward(id) })
  const reloadBrowser = async (id: string) => {
    await ensureBrowser(id)
    return browsers.reload(id, (capsuleId, remote) => remote
      ? remoteCapsules.inspect(remote, capsuleId)
      : capsuleClient.call('capsule.inspect', { capsuleId }))
  }
  browsers.contextMenuReload = reloadBrowser
  handle('browser:reload', async (id: string) => { await reloadBrowser(id) })
  handle('browser:stopLoading', (id: string, navigationId: string) => browsers.stopLoading(id, navigationId))
  handle('browser:zoom', (id: unknown, step: unknown) => {
    if (typeof id !== 'string' || !id) throw new TypeError('Browser zoom needs one Browser id.')
    return browsers.zoom(id, step as BrowserZoomStep)
  })
  const detachZoomCommands = args.zoomCommands?.attach({
    browserIdFor: page => browsers.browserIdForContents(page),
    zoomBrowser: (browserId, step) => { browsers.zoom(browserId, step) },
    isWorkbench: page => {
      const window = BrowserWindow.fromWebContents(page)
      return window?.webContents === page && args.workbenchWindows.documentForWindow(window) !== null
    },
    workbench: contents
  })
  handle('browser:readPageSummary', async (id: unknown, navigationId: unknown, url: unknown) => {
    if (typeof id !== 'string' || !id || typeof navigationId !== 'string' || !navigationId || typeof url !== 'string' || !url)
      throw new TypeError('A page excerpt requires an exact Browser, navigation and URL.')
    return await browsers.readPageSummary(id, navigationId, url)
  })
  handle('browser:findInPage', async (id: unknown, text: unknown, request: unknown) => {
    const forward = request && typeof request === 'object' ? Reflect.get(request, 'forward') : undefined
    const newSession = request && typeof request === 'object' ? Reflect.get(request, 'newSession') : undefined
    if (typeof id !== 'string' || !id || typeof text !== 'string' || !text || text.length > BROWSER_FIND_MAX_LENGTH ||
      typeof forward !== 'boolean' || typeof newSession !== 'boolean') {
      throw new TypeError(`Find in page needs one Browser id, a query of at most ${BROWSER_FIND_MAX_LENGTH} characters and a direction.`)
    }
    return await browsers.findInPage(id, text, { forward, newSession })
  })
  handle('browser:stopFindInPage', async (id: string, request: unknown) => {
    const focusPage = request && typeof request === 'object' ? Reflect.get(request, 'focusPage') : undefined
    if (typeof focusPage !== 'boolean') throw new TypeError('Stopping find in page needs to say whether focus returns to the page.')
    browsers.stopFindInPage(id, { focusPage })
  })
  handleWithEvent('browser:getRecoveryPreview', async (event, id: string): Promise<BrowserRecoveryPreviewReadResult> => {
    try {
      const scope = await resolveRecoveryPreviewScope(id)
      if (!scope) return {
        status: 'unavailable', warning: 'The original Browser Profile for this preview is unconfirmed. The page and Retry remain available.'
      }
      return await browserRecoveryPreviews.read(scope)
    } catch {
      return { status: 'unavailable', warning: 'The original Browser preview could not be read. The page and Retry remain available.' }
    }
  })
  handleWithEvent('browser:getLastSeenFavicons', async (_event, ids: unknown) => {
    if (!Array.isArray(ids) || ids.length > BROWSER_LAST_SEEN_FAVICON_BATCH || ids.some(id => typeof id !== 'string' || !id)) {
      throw new TypeError(`Last-seen Browser icons are read for at most ${BROWSER_LAST_SEEN_FAVICON_BATCH} Browser ids.`)
    }
    const scopes = new Map<string, BrowserRecoveryPreviewScope>()
    const unresolved = (ids as string[]).filter(id => {
      const scope = browsers.recoveryPreviewScope(id)
      if (scope) scopes.set(id, scope)
      return !scope
    })
    if (unresolved.length) {
      const graph = (await spatialState.read())?.graph ?? null
      for (const id of unresolved) {
        // An unconfirmed saved owner only leaves that page without a remembered icon.
        let scope = browsers.recoveryPreviewScope(id)
        try { scope ??= savedRecoveryPreviewScope(graph, id) } catch { scope = null }
        if (scope) scopes.set(id, scope)
      }
    }
    const found = await Promise.all([...scopes].map(async ([id, scope]) => {
      const page = await browserRecoveryPreviews.readPage(scope)
      return page.status === 'available' && page.memory.favicon
        ? [[id, { url: page.memory.url, faviconDataUrl: page.memory.favicon.dataUrl }] as const] : []
    }))
    return Object.fromEntries(found.flat())
  })
  handleWithEvent('browser:switchProfile', (event, id: string, profileId: string) => ipcResult(async () => {
    await ensureBrowser(id)
    const page = await browsers.switchProfile(id, profileId)
    return { id: page.id, navigationId: page.navigationId, mode: page.mode, profileId: page.profileId } satisfies BrowserProfileBinding
  }))
  // Every surface renders Main's one committed list; the manager announces each commit once.
  browserProfiles.onChange(({ revision, sequence, profiles, folders, views, proxyAssets }) => {
    if (!contents.isDestroyed()) contents.send('browser:profilesChanged', { revision, sequence, profiles, folders, views, proxies: proxyAssets })
  })
  // Native application changes do not invent a persistent metadata revision.
  browserProfiles.onEnvironmentApplicationChange(() => {
    if (!contents.isDestroyed()) contents.send('browser:profilesChanged', readBrowserProfileSnapshot(browserProfiles))
  })
  registerBrowserProfileEditorIpc({ handle: handleWithEvent, profiles: browserProfiles, openBookmark: openProfileBookmark, actor: () => nameChangeRequests.getStore()?.context.actor })
  // Profile handlers return their refusals as data so the Renderer keeps each error code.
  handleWithEvent('browser:listProfiles', (event) => ipcResult(async () => {
    await browserProfiles.initialize()
    return browserProfiles.listProfiles()
  }))
  handleWithEvent('browser:saveProxy', (event, edit: import('@agentmux/core/control').BrowserProxyEdit, proxyId?: string, expectedRevision?: string) => ipcResult(async () => {
    await browserProfiles.initialize()
    return browserProfiles.saveProxy(edit, proxyId, expectedRevision)
  }))
  handleWithEvent('browser:deleteProxy', (event, proxyId: string, expectedRevision: string) => ipcResult(async () => {
    await browserProfiles.initialize()
    return browserProfiles.deleteProxy(proxyId, expectedRevision)
  }))
  handleWithEvent('browser:assignProxy', (event, proxyId: string, expectedRevision: string, items: import('@agentmux/core/control').BrowserProfileSelectionItem[]) => ipcResult(async () => {
    await browserProfiles.initialize()
    return browserProfiles.assignProxy(proxyId, expectedRevision, items)
  }))
  handleWithEvent('browser:readProfileTrash', () => ipcResult(async () => {
    await browserProfiles.initialize()
    await browserProfiles.refresh()
    return { revision: browserProfiles.listRevision(), sequence: browserProfiles.listSequence(), entries: browserProfiles.listTrash(), legacyPendingDeletes: browserProfiles.listLegacyPendingDeletes() }
  }))
  handleWithEvent('browser:restoreProfile', (_event, archiveId: string, expectedRevision: string, folderId?: string | null) =>
    ipcResult(() => browserProfiles.restoreProfile(archiveId, expectedRevision, folderId)))
  handleWithEvent('browser:saveProfileView', (_event, label: string, query: import('@agentmux/core/control').BrowserProfileQuery, expectedRevision: number, viewId?: string) => ipcResult(() => browserProfiles.saveView(label, query, expectedRevision, viewId)))
  handleWithEvent('browser:deleteProfileView', (_event, viewId: string, expectedRevision: number) => ipcResult(() => browserProfiles.deleteView(viewId, expectedRevision)))
  handleWithEvent('browser:bulkUpdateProfiles', (_event, items: import('@agentmux/core/control').BrowserProfileSelectionItem[], action: import('@agentmux/core/control').BrowserProfileBulkAction) => ipcResult(() => browserProfiles.bulkUpdate(items, action)))
  handleWithEvent('browser:renameProfileFolder', (_event, folderId: string, label: string, expectedRevision: number) => ipcResult(() => browserProfiles.renameFolder(folderId, label, expectedRevision)))
  handleWithEvent('browser:deleteProfileFolder', (_event, folderId: string, expectedRevision: number) => ipcResult(() => browserProfiles.deleteFolder(folderId, expectedRevision)))
  handleWithEvent('browser:setDefaultProfile', (event, profileId: string) => ipcResult(() => browserProfiles.setDefaultProfile(profileId)))
  const profileUsage = createBrowserProfileUsage({
    taskReferences: profileId => browsers.taskProfileReferences(profileId),
    open: profileId => browsers.profileUses(profileId),
    readSaved: () => spatialState.read(),
    nativeUse: profileId => browserProfiles.nativeUse(profileId),
    deleteProfile: (profileId, approval, expectedRevision, assertUnused) => browserProfiles.deleteProfile(profileId, approval, expectedRevision, assertUnused)
  })
  handleWithEvent('browser:setProfileTrashRetention', (_event, archiveId: string, expectedRevision: string, purgeId: string, deleteAfter: number | null) =>
    ipcResult(() => browserProfiles.setTrashRetention(archiveId, expectedRevision, purgeId, deleteAfter)))
  handleWithEvent('browser:purgeProfile', (_event, archiveId: string, expectedRevision: string, purgeId: string) =>
    ipcResult(() => browserProfiles.purgeProfile(archiveId, expectedRevision, purgeId, profileId => profileUsage.assertUnused(profileId))))
  handleWithEvent('browser:inspectProfilePurge', (_event, purgeId: string) => ipcResult(() => browserProfiles.inspectTrashPurge(purgeId)))
  let cleanupProfileTrashRunning = false
  const cleanupProfileTrash = async () => {
    if (cleanupProfileTrashRunning) return
    cleanupProfileTrashRunning = true
    try { await browserProfiles.initialize(); await browserProfiles.cleanupApprovedTrash(profileId => profileUsage.assertUnused(profileId)) }
    catch (cause) { console.warn('Retained Profile cleanup is unavailable. Original entries and operations are kept.', cause instanceof Error ? cause.message : String(cause)) }
    finally { cleanupProfileTrashRunning = false }
  }
  const profileTrashTimer = setInterval(() => { void cleanupProfileTrash() }, 60_000)
  profileTrashTimer.unref()
  void cleanupProfileTrash()
  handleWithEvent('browser:deleteProfile', (event, profileId: string, approval: BrowserProfileDeleteApproval, expectedRevision: string) =>
    ipcResult(() => profileUsage.deleteProfile(profileId, approval, expectedRevision)))
  // Site data is cleared inside the Profile's own session, which only a confirmed Profile resolves to.
  const profileSites = createBrowserProfileSiteData({ session: profileId => browserProfiles.sessions.nativeSession(profileId) })
  handleWithEvent('browser:listProfileSites', (event, profileId: string) => ipcResult(async () => {
    await browserProfiles.initialize()
    return await profileSites.list(profileId)
  }))
  handleWithEvent('browser:clearProfileSite', (event, profileId: string, site: string, approval: BrowserProfileClearSiteApproval) => ipcResult(async () => {
    await browserProfiles.initialize()
    await profileSites.clear(profileId, site, approval)
  }))
  // The saved address is read at call time; the Renderer names only the Profile, never the URL.
  const profileExitCheck = createBrowserProfileExitCheck({
    session: profileId => browserProfiles.sessions.nativeSession(profileId),
    prepare: profileId => browserProfiles.prepareSession(profileId),
    fetch: (profileId, address, signal) => browserProfiles.sessions.fetch(profileId, address, signal),
    now: () => performance.now()
  })
  const profileNetworkControl = createBrowserProfileNetworkControl({ profiles: browserProfiles, proxyAuth: profileProxyAuth,
    checkExit: profileExitCheck, checkAddress: () => config.browser.exitCheckUrl ?? '',
    reconnect: profileId => browserProfiles.sessions.nativeSession(profileId).closeAllConnections() })
  handleWithEvent('browser:readProfileProxySignIn', (event, profileId: string) => ipcResult(async () => {
    await browserProfiles.initialize()
    browserProfiles.resolvePartition(profileId)
    const username = await profileProxyAuth.username(profileId)
    return username === null ? null : { username }
  }))
  handleWithEvent('browser:setProfileProxySignIn', (event, profileId: string, signIn: { username: string; password: string } | null) => ipcResult(async () => {
    return await profileNetworkControl.setProxySignIn(profileId, signIn)
  }))
  handleWithEvent('browser:probeProfileNetwork', (event, profileId: string, operationId: string) => ipcResult(async () => {
    return await profileNetworkControl.probe(profileId, operationId)
  }))
  handleWithEvent('browser:profileNetworkHistory', (event, profileId: string, operationId?: string, before?: string) => ipcResult(async () => {
    return await browserProfiles.networkHistory(profileId, operationId, before)
  }))
  handleWithEvent('browser:checkProfileExit', (event, profileId: string) => ipcResult(async () => {
    return await profileNetworkControl.checkExit(profileId)
  }))
  handleWithEvent('browser:detectProfileImportSources', (event) => ipcResult(() => browserProfiles.detectImportSources()))
  handleWithEvent('browser:importProfile', (event, sourceToken: string, label: string) =>
    ipcResult(() => browserProfiles.importProfile(sourceToken, label)))
  handleWithEvent('browser:listInputHistory', async (event, target: BrowserInputHistoryTarget, detail?: 'saved') => {
    const scope = resolveInputHistoryScope(target)
    if (detail === 'saved') return scope.profileId === null ? { scope, entries: [] } : browserInputHistory.list(scope)
    return listBrowserInputHistoryWithAppearance(scope, {
      history: browserInputHistory, graph: async () => (await spatialState.read())?.graph ?? null,
      knownScopes: () => browsers.knownRecoveryPreviewScopes(), previews: browserRecoveryPreviews
    })
  })
  handleWithEvent('browser:recordInputHistory', async (event, target: BrowserInputHistoryTarget, text: string) => {
    const scope = resolveInputHistoryScope(target)
    if (scope.profileId === null) return { scope, entries: [], outcome: 'private' }
    const result = await browserInputHistory.record(scope, text)
    // A native commit may precede this write. The same producer can now patch the admitted record;
    // it observes only the exact existing Browser and never awaits decoration or delays navigation.
    if (result.outcome === 'recorded' && target.kind === 'browser') browsers.refreshInputHistoryAppearance(target.browserId, scope.profileId)
    return result
  })
  handleWithEvent('browser:removeInputHistory', async (event, target: BrowserInputHistoryTarget, scope: BrowserInputHistoryScope, text: string) => {
    const actual = requireInputHistoryScope(target, scope)
    return actual.profileId === null ? { scope: actual, entries: [] } : await browserInputHistory.remove(actual, text)
  })
  handleWithEvent('browser:clearInputHistory', async (event, target: BrowserInputHistoryTarget, scope: BrowserInputHistoryScope) => {
    const actual = requireInputHistoryScope(target, scope)
    return actual.profileId === null ? { scope: actual, entries: [] } : await browserInputHistory.clear(actual)
  })
  handle('browser:openDevTools', async (id: string) => { await ensureBrowser(id); return browsers.openDevTools(id) })
  handle('browser:setViewport', async (id: string, viewport: BrowserViewport) => { await ensureBrowser(id); await browsers.setViewport(id, viewport) })
  handle('browser:captureScreenshot', async (id: string) => { await ensureBrowser(id); return await browsers.captureScreenshot(id) })
  /**
   * 跑一段 Agent 写的程序。**授权闸在这里，不在调用方。**
   *
   * 放这一层是因为这是所有调用方的必经之路（今天是 Control 的 browser.run，明天可能是别的）。
   * 放在 Control 那一侧的话，每多一个入口就要记得再写一遍同样的检查——而漏写是静默的：
   * 那条新入口会在开关关着的时候照样跑。
   *
   * 拒绝要说清去哪开（RED-LINES.md《降级如何表达》）。
   */
  handleWithEvent('browser:runScript', async (
    event,
    id: string,
    program: string | import('@agentmux/core/control').BrowserScreenshot,
    operator?: import('@agentmux/browser/model').BrowserOperator,
    operationId?: string,
    caller?: Pick<import('@agentmux/core').AgentMuxControlCaller, 'agentSessionId'>
  ) => {
    return browserRunResult(async () => {
      // The refusal carries its code (BROWSER_AUTOMATION_DISABLED, or a Profile's Agent switch): control-host
      // reads error.code, and CONTROL_FAILED would read as "retry", which never helps here.
      const capture = typeof program === 'string' ? undefined : await screenshots.prepare(id, program, caller)
      if (!capture) await browserAutomation(id, caller)
      const code = typeof program === 'string' ? program : capture!.code
      // 第四个位置是 `replayOf`，这条路上永远没有（回放走 `browser:runReplay`）。这个 undefined 洞
      // 必须显式留着：少写一个位置就是把 operationId 喂进 replayOf，于是这次操作被记成"某个操作的
      // 回放"，而调用方拿着的 id 谁也不认识——两边各自看起来都正常。
      // Read the original receipt before acquiring a cold page. Journal.start remains the
      // final atomic arbiter when another request accepts this identity after the read.
      if (operationId !== undefined && await browsers.getOperation(operationId)) throw browserOperationAlreadyExistsError()
      if (externalBrowsers.has(id)) {
        workspace(config, externalBridge.require(id).workspaceId)
        await capture?.check()
        const result = await externalBrowsers.runScript(id, code, operator, operationId)
        return capture ? capture.deliver(result) : result
      }
      await ensureBrowser(id)
      const result = await browsers.runScript(id, code, operator, undefined, operationId, undefined, false, undefined, caller, capture?.check)
      return capture ? capture.deliver(result) : result
    })
  })
  handleWithEvent('browser:setOperatorAvatar', async (event, input: Parameters<import('../shared/contracts.js').AgentMuxDesktopApi['browser']['setOperatorAvatar']>[0]) => {
    return await browsers.setOperatorAvatar(input)
  })
  handleWithEvent('browser:checkOutcomeFields', async (event, id: string, input: import('@agentmux/browser/model').BrowserOutcomeFieldRunInput) => {
    await browserAutomation(id, undefined)
    await ensureBrowser(id)
    return await browsers.checkOutcomeFields(id, input, 'human')
  })
  handleWithEvent('browser:verifyOutcome', async (event, id: string, operationId: string) => {
    await ensureBrowser(id)
    return await browsers.verifyOutcome(id, operationId)
  })
  handleWithEvent('browser:listOperationHistory', async (event, browserId?: string) => {
    return await browsers.listOperationHistory(browserId)
  })
  handleWithEvent('browser:getOperation', async (event, operationId: string) => {
    return await browsers.getOperation(operationId)
  })
  handleWithEvent('browser:getStepEvidence', async (event, operationId: string, sequence: number) => {
    return await browsers.getStepEvidence(operationId, sequence)
  })
  handleWithEvent('browser:readStepResult', async (event, operationId: string, sequence: number, options?: BrowserResultReadOptions) => {
    return await readRetainedStepResult(operationId, sequence, options)
  })
  // 取消不过 `agentAutomation` 闸，而 runScript 过。这不是漏了：那个闸挡的是「让 Agent 去驱动页面」，
  // 而这条是**停下**驱动。开关关掉之后仍然能停掉一个正在跑的操作，否则用户一旦关掉总开关就再也
  // 停不了手上这一个——把一道拒绝新动作的闸变成了一次能力损失。
  handleWithEvent('browser:stopOperationById', async (event, operationId: string) => {
    return await stopBrowserOperation(operationId)
  })
  handleWithEvent('browser:replayPlan', async (event, operationId: string) => {
    return await browsers.replayPlan(operationId)
  })
  handleWithEvent('browser:takeControl', async (event, id: string) => {
    browsers.takeControl(id)
  })
  handleWithEvent('browser:returnControl', async (event, id: string, input?: import('../shared/contracts.js').BrowserControlHandoff) => {
    const page = await browsers.returnControl(id, input)
    return { id: page.id, navigationId: page.navigationId, ...(page.control && { control: page.control }) } satisfies BrowserControlReceipt
  })
  handleWithEvent('browser:runReplay', async (event, id: string, plan: import('@agentmux/browser/model').BrowserReplayPlan, operator?: import('@agentmux/browser/model').BrowserOperator, caller?: Pick<import('@agentmux/core').AgentMuxControlCaller, 'agentSessionId'>) => {
    await browserAutomation(id, caller)
    await ensureBrowser(id)
    return await browsers.runReplay(id, plan, operator, caller)
  })
  handleWithEvent('browser:selectElement', async (event, id: string) => {
    await ensureBrowser(id)
    return await browsers.selectElement(id)
  })
  handleWithEvent('browser:startDemonstration', async (event, id: string) => {
    await ensureBrowser(id)
    return await browsers.startDemonstration(id)
  })
  handleWithEvent('browser:stopDemonstration', async (event, id: string) => {
    return await browsers.stopDemonstration(id)
  })
  handleWithEvent('browser:listDemonstrations', () => browserDemonstrations.history())
  handleWithEvent('browser:inspectDemonstration', (_event, ref: import('../shared/browser-demonstration.js').BrowserDemonstrationReference) =>
    browserDemonstrations.inspect(ref))
  handleWithEvent('browser:discardDemonstration', async (event, ref: import('../shared/browser-demonstration.js').BrowserDemonstrationReference) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const removed = await browserDemonstrations.discard(ref, async draft => {
      if (!parent || parent.isDestroyed()) return false
      const answer = await dialog.showMessageBox(parent, {
        type: 'warning', message: 'Remove this recording draft?',
        detail: `Recording ${draft.id} · Browser ${draft.browserId} · ${draft.steps.length} steps\nThis cannot be undone. Saved tasks and their runs will remain.`,
        buttons: ['Keep draft', 'Remove draft'], defaultId: 0, cancelId: 0, noLink: true
      })
      return !parent.isDestroyed() && answer.response === 1
    })
    if (removed) {
      // A closed source does not have to be recreated to discard a saved draft.
      try { if (browsers.target(ref.browserId)) await browsers.getDemonstration(ref.browserId) }
      catch { console.warn('The updated demonstration could not be published to the original page.') }
    }
    return removed
  })
  handleWithEvent('browser:getDemonstration', async (event, id: string) => {
    await ensureBrowser(id)
    return await browsers.getDemonstration(id)
  })
  handleWithEvent('browser:getTaskAssets', async (event, id: string) => {
    await ensureBrowser(id)
    return await browsers.getTaskAssets(id)
  })
  handleWithEvent('browser:prepareAgentWorkspace', async (_event, input: unknown) => {
    const request = parseAgentMuxControlRequest({ ...(input as object), schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(), operation: 'browser.agent-workspace.prepare' })
    const result = await executeControl(request)
    if (result.operation !== 'browser.agent-workspace.prepare') throw new Error('Unexpected Browser directory preparation receipt.')
    const { operation: _, ...receipt } = result
    return receipt
  })
  handleWithEvent('browser:controlTask', async (event, request: unknown) => {
    return await controlBrowserTask(request)
  })
  handleWithEvent('browser:importTaskAsset', async (event, id: string, input: Parameters<BrowserViewManager['importTaskAsset']>[1]) => {
    return await browsers.importTaskAsset(id, input)
  })
  handleWithEvent('browser:inspectTaskAssetCreation', (_event, id: string, input: Parameters<BrowserViewManager['inspectTaskAssetCreation']>[1]) => browsers.inspectTaskAssetCreation(id, input))
  handleWithEvent('browser:saveTaskAssetDraft', async (event, id: string, assetId: string, revision: number, content: BrowserTaskContent) => {
    await ensureBrowser(id)
    return await browsers.saveTaskAssetDraft(id, assetId, revision, content)
  })
  handleWithEvent('browser:saveTaskAssetVersion', async (event, id: string, assetId: string, revision: number, content: BrowserTaskContent) => {
    await ensureBrowser(id)
    return await browsers.saveTaskAssetVersion(id, assetId, revision, content)
  })
  handleWithEvent('browser:locateTaskAssetStep', async (event, id: string, assetId: string, revision: number, stepId: string) => {
    await ensureBrowser(id)
    return await browsers.locateTaskAssetStep(id, assetId, revision, stepId)
  })
  const disposeBrowserTraffic = registerBrowserTrafficIpc({ handle: handleWithEvent, browsers,
    changed: () => { if (!contents.isDestroyed()) contents.send(BROWSER_TRAFFIC_CHANGED_CHANNEL) } })
  registerBrowserTaskParallelIpc({ handle: handleWithEvent, browsers, authorize: (id, profileId) => browserAutomation(id, undefined, profileId) })
  handleWithEvent('browser:runTaskBatch', async (event, input: BrowserTaskBatchInput) => {
    await browserAutomation(input.browserId, undefined)
    await ensureBrowser(input.browserId)
    return await browsers.runTaskBatch(input)
  })
  handleWithEvent('browser:stopTaskBatch', async (event, id: string, batchId: string) => {
    return await browsers.stopTaskBatch(id, batchId)
  })
  handleWithEvent('browser:runTaskAsset', async (event, input: BrowserTaskAssetRunInput) => {
    await browserAutomation(input.browserId, undefined)
    await ensureBrowser(input.browserId)
    return await browsers.runTaskAsset(input)
  })
  handleWithEvent('browser:stopTaskAsset', async (event, id: string, runId: string) => {
    return await browsers.stopTaskAsset(id, runId)
  })
  handleWithEvent('browser:answerAppLink', async (event, id: string, requestId: string, allow: boolean, remember: boolean) => {
    await browsers.answerAppLink(id, requestId, allow, remember)
  })
  handleWithEvent('browser:answerSitePermission', (_event, id: string, input: Parameters<BrowserViewManager['answerSitePermission']>[1]) => browsers.answerSitePermission(id, input))
  handleWithEvent('browser:forgetSitePermission', (_event, id: string, input: Parameters<BrowserViewManager['forgetSitePermission']>[1]) => browsers.forgetSitePermission(id, input))
  handleWithEvent('browser:retrySitePermissions', (_event, id: string) => browsers.retrySitePermissions(id))
  handleWithEvent('browser:answerCertificate', (event, id: string, input: Parameters<BrowserViewManager['answerCertificate']>[1]) => {
    return browsers.answerCertificate(id, input)
  })
  handleWithEvent('browser:cancelElementSelection', async (event, id: string) => {
    await browsers.cancelElementSelection(id)
  })
  handleWithEvent('browser:setAnnotationMarkers', async (
    event,
    id: string,
    navigationId: string,
    markers: BrowserAnnotationMarker[]
  ) => {
    await browsers.setAnnotationMarkers(id, navigationId, markers)
  })
  handleWithEvent('browser:registerPresentation', async (event, input: BrowserPresentationRegistration) => {
    const sender = event.sender, frame = event.senderFrame
    const originalDocument = frame ? { processId: frame.processId, frameToken: frame.frameToken } : null
    await browsers.prepareForConsumption(input.browserId)
    return browsers.registerPresentation(sender, frame, input, originalDocument)
  })
  handleWithEvent('browser:updatePresentation', (event, leaseId: string, geometry: BrowserPresentationGeometry) => {
    browsers.updatePresentation(event.sender, event.senderFrame, leaseId, geometry)
  })
  handleWithEvent('browser:removePresentation', (event, leaseId: string) => {
    browsers.removePresentation(event.sender, event.senderFrame, leaseId)
  })
  handleWithEvent('browser:armPresentationCapture', (event, leaseId: string) => {
    return browsers.armPresentationCapture(event.sender, event.senderFrame, leaseId)
  })
  handleWithEvent('browser:ackPresentationCapture', (event, captureId: string, ack: BrowserPresentationCaptureAck) => {
    return browsers.ackPresentationCapture(event.sender, event.senderFrame, captureId, ack)
  })
  handleWithEvent('browser:activatePresentation', async (event, leaseId: string, activation: BrowserPresentationActivation) => {
    const receipt = await browsers.activatePresentation(event.sender, event.senderFrame, leaseId, activation)
    if (receipt.outcome === 'selected' || receipt.outcome === 'input-dispatched') {
      try { await nativeChrome.refresh(browsers.presentationWindowForLease(event.sender, event.senderFrame, leaseId)) }
      catch {
        // Activation has already acted. An observation failure must not turn
        // that original receipt into a rejection or authorize replaying input.
        try { contents.send(NATIVE_OVERLAY_WARNING_CHANNEL, { message: 'The original Browser activation receipt is retained. Floating control refresh is unconfirmed; keep using the original Browser and reopen its floating control.' }) }
        catch { console.warn('Native floating control refresh observation ended after the original Browser activation.') }
      }
    }
    return receipt
  })
  registerBrowserResourceIpc({ handle,
    browsers: { release: browsers.release.bind(browsers), restore: ensureBrowser, resourceTargets: browsers.resourceTargets.bind(browsers) },
    processes: () => new Map(app.getAppMetrics().map(process => [process.pid, process.creationTime])),
    workspace: value => verifiedBrowserWorkspace(config.workspaces, value)
  })
  handleWithEvent('browser:restoreResource', async (event, id: string, controlRequestId?: string) => {
    const admitted = controlRequestId === undefined ? nameChangeRequests.getStore()! : controlBridge.nameRequest(controlRequestId,
      request => request.operation === 'browser.restore' && request.browserId === id)
    return await nameChangeRequests.run(admitted, async () => {
      await ensureBrowser(id)
      const target = browsers.target(id)
      if (!target || target.id !== id || target.source !== 'embedded' || target.status !== 'ready') {
        throw new AgentMuxError('The original Browser restoration observation is unconfirmed. Keep its identity and original request; do not automatically repeat the operation.', 'CONTROL_UNAVAILABLE')
      }
      return target
    })
  })
  handle('browser:close', closeBrowserResource)
  const detach = args.runtime.attach(contents)
  const rpcHttp = agentMuxRpcHttpOptions()
  channelMetadata = registerConnectorIpc({ handleWithEvent, runtime: args.runtime,
    metadata: { publish: (watchId, change) => { if (!args.window.isDestroyed() && !contents.isDestroyed()) contents.send(CONNECTION_METADATA_CHANGED_CHANNEL, { watchId, change }) },
      observation: (watchId, state) => { if (!args.window.isDestroyed() && !contents.isDestroyed()) contents.send(CONNECTION_METADATA_OBSERVATION_CHANNEL, { watchId, state }) } } })
  registerMoteChatIpc({ handleWithEvent, runtime: args.runtime })
  registerMoteConnectionIpc({ handleWithEvent, runtime: args.runtime })
  registerMoteDialogueIpc({ handleWithEvent, runtime: args.runtime })
  handle('automation:workspace', (hostId: unknown, method: unknown, input: unknown, original?: import('../shared/contracts').AutomationConnection) =>
    ipcResult(() => callAutomationWorkspace(args.runtime.callOriginalCore.bind(args.runtime), hostId, method, input, original,
      (id, host) => args.runtime.automationOwner(id, host))))
  handle('automation:call', (method: unknown, params: unknown) => ipcResult(async () => {
    if (!isAutomationHookMethod(method))
      throw new AgentMuxError('Choose a supported Automation event action.', 'INVALID_CONTROL_REQUEST')
    return args.runtime.callOriginalCore('local', method, parseAutomationHookParams(method, params), { transport: 'unix' })
  }))
  // Only the trusted application document may submit a new credential. Never forward it to RPC.
  const humanAccounts = createHumanAccounts(dirname(desktopAgentSessionStorePath()))
  handle('userContext:configureAccount', (input: import('../shared/contracts.js').PersonalAccountInput) => ipcResult(async () => {
    if (!input || typeof input.token !== 'string') throw new AgentMuxError('Enter a user token.', 'INVALID_CONTROL_REQUEST')
    const { token, expectedAccountId, ...identity } = input
    const selection = parseUserContextParams('context.account', identity)
    const { adapterId } = selection
    const readAccounts = () => args.runtime.callOriginalCore('local', 'context.accounts', { adapterId }, { transport: 'unix' })
    if ((await readAccounts()).custom)
      throw new AgentMuxError('This Host uses a custom token file. Update that file and check again.', 'HUMAN_ACCOUNT_CUSTOM')
    const saved = await humanAccounts.save({ ...selection, token: token.trim(), ...(expectedAccountId !== undefined && { expectedAccountId }) })
    const confirmed = await readAccounts().catch(() => undefined)
    if (!confirmed?.accountIds.includes(saved.accountId))
      throw new AgentMuxError('Saved locally. Refresh accounts on the original Host to confirm the change.', 'HUMAN_ACCOUNT_SAVE_UNCONFIRMED')
    return saved
  }))
  // Desktop owns this folder. Never accept a renderer path or open a token file.
  handle('userContext:openDefaultFolder', () => ipcResult(async () => {
    const error = await shell.openPath(dirname(desktopAgentSessionStorePath()))
    if (error) throw new Error('Could not open the default folder. Check your file manager or use a custom token path.')
  }))
  const contextReads = registerUserContextIpc({ handle: handleWithEvent, runtime: args.runtime,
    windowForDocument: scope => scope ? args.workbenchWindows.windowForDocument(scope) : args.window })
  handle('moteGroup:call', (method: unknown, params: unknown) => ipcResult(async () => {
    if (method === 'space.mote.direct.list' || method === 'space.mote.direct.inspect' || method === 'space.mote.direct.image.read')
      return args.runtime.callOriginalCore('local', method, parseMoteDirectParams(method, params), { transport: 'unix' })
    if (!isMoteGroupMethod(method) || method === 'space.mote.group.reply' || method === 'space.mote.group.discuss') throw new Error('This is not a Mote Group client action.')
    return args.runtime.callOriginalCore('local', method, parseMoteGroupParams(method, params), { transport: 'unix' })
  }))
  registerMotePreferencesIpc({ handleWithEvent, socketPath: desktopBusinessSocketPath(), runtime: args.runtime })
  const executionBindingTransport = createDesktopExecutionBindings(args.runtime)
  const { bindings: executionBindings, readers: executionBindingReaders } = executionBindingTransport
  registerExecutionBindingIpc({ handle: handleWithEvent, bindings: executionBindings, readers: executionBindingReaders,
    coordinatorTarget: () => args.runtime.executionCoordinatorTarget(),
    coordinator: target => args.runtime.assertExecutionCoordinator(target),
    project: (hostId, session) => args.runtime.projectAgentCreation(hostId, session, config) })
  const control = new AgentMuxControlServer({
    exposedMethods: desktopRpcMethods(),
    meshDiagnostics: async context => ({ report: await localMeshReport(context.signal) }),
    executionBindings,
    forwardingPeer: { authoritySocketPath: defaultAgentMuxControlSocketPath() },
    capsules: capsulePresentation({ ...capsulePresentationPorts, inspect: id => capsuleClient.call('capsule.inspect', { capsuleId: id }) }),
    capsuleInput: capsuleReplies,
    agentLearning: agentLearningAuthority,
    inputContextCaptures,
    nativeDesktop: createNativeDesktopPublicOwner(getNativeDesktopOwner(), { hostId: 'local' },
      { captureSelection: () => captureSurface.captureSelection(BrowserWindow.getFocusedWindow() === null) }),
    images: screenshotPins,
    windows: args.workbenchWindows,
    storageRecoveryExports,
    sequences: captureSequences,
    captures: createAppCapturePort(appCaptureSource, appRecordings),
    observeHumanContextPageDefaults: observeHumanContextPageDefaults(configOwner),
    approvePageGrant: (intent, signal) => confirmAppPageGrant(args.workbenchWindows, intent, signal),
    deliveryAttempts,
    ...(args.clientIncidents ? { clientIncidents: () => args.clientIncidents! } : {}),
    clientNotifications: clientNotificationsPort(deliveryAttempts.hostId, (request, signal) => executeControl(request, undefined, signal)),
    moteContext: moteContextEvidencePort(deliveryAttempts.hostId, request => executeControl(request)),
    execute: (request, nameContext, originalContext) => executeControl(request, nameContext, originalContext?.signal, originalContext?.authorizePageFocus),
    nameHistory: query => args.runtime.callOriginalCore('local', 'name.history', query, { principal: { kind: 'user', id: `local-user:${process.getuid?.() ?? 'current'}` } }),
    spatialState,
    spatialPresentation: async ({ target, presentation = true }, context) => {
      if (presentation === 'appearance' || Object.values(target).some(Boolean)) return {}
      const observed = await controlBridge.execute({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
        requestId: mintObjectId(), operation: 'space.ls', target: {}, presentation }, context.signal)
      context.signal?.throwIfAborted()
      if (observed.operation !== 'space.ls' || observed.catalog.survey === undefined) {
        throw new AgentMuxError('The original Survey presentation is unavailable. Host resources and saved references are retained; retry presentation.', 'CONTROL_UNAVAILABLE')
      }
      return { survey: observed.catalog.survey }
    },
    files: publicFiles,
    git: publicGit,
    fileUploads: new FileUploadOwner(),
    topics: { call: (method, params, context) => args.runtime.callOriginalCore('local', method, params as never, context ?? { transport: 'unix' }) as Promise<import('@agentmux/core').TopicResult<typeof method>> },
    objectAvatars,
    moteAvatars,


    conversationLandmarks,
    notebookStore,
    notebookObservation: notebookObservation.owner,
    goalChanges: desktopGoalChanges(args.runtime),
    goalControl: (request, _name, originalContext) => executeGoal(request, originalContext),
    applicationAccess: args.applicationAccess,
    spaceClose: workbenchClose,
    hostMaintenance,
    hostConfiguration: hostId => structuredClone(configOwner.current.hosts.find(host => host.id === hostId) ?? null),
    nodeLocatorHosts: () => configOwner.current.hosts.map(host => host.id),
    hostTailcatKey: (input, signal) => args.runtime.callOriginalCore('local', 'settings.hosts.tailcat-key', input, { transport: 'unix', ...(signal ? { signal } : {}) }),
    hostTailcat: async (hostId, signal) => (await args.runtime.callOriginalCore(hostId, 'settings.hosts.inspect', { hostId: 'local' }, { transport: 'unix', ...(signal ? { signal } : {}) })).tailcat,
    tailcatConfiguration: new SettingsTailcatConfiguration(configOwner, async signal => (await args.runtime.callOriginalCore('local', 'settings.hosts.inspect', { hostId: 'local' }, { transport: 'unix', ...(signal ? { signal } : {}) })).tailcat),
    notesStorage: notesStorageOwner,
    coreClients: hostId => args.runtime.rpcClients(hostId),
    messageProjection: projectedMessagePort(controlBridge, args.runtime),
    mountedTerminal: new MountedTerminalOwner(join(app.getPath('userData'), 'mounted-terminal-requests'),
      (plan, signal) => args.runtime.openReviewedProjectTerminal(plan, signal),
      (plan, signal) => args.runtime.inspectReviewedProjectTerminal(plan, signal)),
    callOriginalCore: (hostId, method, params, context) => args.runtime.callOriginalCore(hostId, method, params, context),
    snapshot: params => observeClientRpcSnapshot(config, args.scratchTopics, params),
    nativeAgentSessions: params => args.runtime.nativeAgentSessions({ hostId: params.hostId, executorId: params.executorId,
      ...(params.workspacePath === undefined ? {} : { workspacePath: params.workspacePath }) }, config),
    nativeAgentHistory: (params, context) => args.runtime.nativeAgentHistory(params, config, context?.signal),
    nativeAgentHistoryResource: (params, context) => args.runtime.nativeAgentHistoryResource(params, config, context?.signal),
    ...(rpcHttp ? { http: rpcHttp } : {}),
    metrics,
    appearance: themeObservation(configOwner),
    toolkit: { subscribe: (toolId, onSnapshot, onEnd, signal, options) => toolkit.subscribe(toolId, onSnapshot, onEnd, signal, options),
      execute: (request, signal, context) => nameChangeRequests.run({
      context: context ?? unknownNameContext(request.operation), operationId: request.requestId
    }, () => toolkit.execute(request, signal, context)) },
    /**
     * 进度订阅直接接到 journal 上，**不经过 Renderer**。
     *
     * 与 `execute` 那条路不同是刻意的：`execute` 走 controlBridge 到 Renderer，因为那些操作要动
     * 工作面（开 Tab、摘 Region、焦点），事实 owner 在那边。进度不是——它的事实 owner 就是这里的
     * journal。绕一趟 Renderer 只会多一个会断的环节，而且断掉的时候订阅会连着没了。
     *
     * 也因此它不受 `requireActive()`（Tab 还在吗）约束：订阅存在的全部理由就是在别的连接、
     * 别的时刻问同一条操作的进展。
     */
    subscribeBrowserOperation: async (request, onEvent) => {
      const subscription = await browserOperationJournal.subscribe(
        request.operationId,
        request.afterSequence,
        (sequenced) => onEvent({ sequence: sequenced.sequence, event: projectBrowserControlEvent(sequenced.event) })
      )
      // backlog 在开场帧之后立刻投递，不混进开场帧本身：开场帧说的是"这条操作现在什么样、有没有
      // 缺口"，backlog 是事件。合进去会让客户端要写两套解析（第一帧带一批、后续一条一条）。
      // `queueMicrotask` 而不是同步 for：同步发的话，这些事件会在 `subscribeBrowserOperation`
      // 返回之前就流出去——也就是在开场帧之前，而缺口必须先到。
      queueMicrotask(() => { for (const event of subscription.backlog) onEvent({ sequence: event.sequence, event: projectBrowserControlEvent(event.event) }) })
      return {
        // Main 的 producer 登记留在本地；公开 completion 只来自已验收的事实，既有 warning 保留。
        runOperation: projectBrowserControlOperation(subscription.operation),
        gap: subscription.gap,
        dispose: () => subscription.dispose()
      }
    }
  }, desktopBusinessSocketPath())
  await control.start()
  const disposeThemeBootstrap = registerThemeBootstrap(ipcMain, args.window, () => config.appearance, () => nativeTheme.shouldUseDarkColors)
  const disposeTerminalBrightness = observeTerminalBrightness(nativeTheme, updateTerminalBrightness)
  const screenshotShortcut = registerScreenshotShortcut({ platform: process.platform, shortcuts: globalShortcut,
    request: (background, timing) => { void globalScreenshot.run(background, timing).catch(reportScreenshotIssue) } })
  handleWithEvent('ui:screenshotShortcutStatus', event => {
    return screenshotShortcut.status
  })
  return async () => {
    acceptingControl = false
    clearInterval(profileTrashTimer)
    await runOwnerDisposals([
      { owner: 'zoom-commands', dispose: () => detachZoomCommands?.() },
      { owner: 'app-recordings', dispose: () => appRecordings.dispose() },
      { owner: 'screenshot-shortcut', dispose: () => screenshotShortcut.dispose() },
      { owner: 'browser-profile-contents', dispose: () => { app.off('web-contents-created', observeProfileContents); app.off('login', answerProfileProxy); disposeProfileProxyAuthSync() } },
      { owner: 'capture-surface', dispose: () => captureSurface.dispose() },
      { owner: 'screenshot-editor', dispose: () => screenshotEditor.dispose() },
      { owner: 'screenshot-pins', dispose: () => screenshotPins.dispose() },
      { owner: 'screenshot-sources', dispose: () => screenshotSources.dispose() },
      { owner: 'screenshot-countdown', dispose: () => screenshotCountdown.dispose() },
      { owner: 'client-incident-runtime', dispose: () => runtimeIncidents?.dispose() },
      { owner: 'app-brand-icon', dispose: appBrandIcon.dispose },
      { owner: 'terminal-brightness', dispose: disposeTerminalBrightness },
      { owner: 'spatial', dispose: () => disposeSpatial() },
      { owner: 'goal-change-reader', dispose: disposeGoalChanges },
      { owner: 'notebook', dispose: () => { notebookObservation.requests.dispose(); disposeNotebook() } },
      { owner: 'toolkit-ipc', dispose: () => disposeToolkitIpc() },
      { owner: 'toolkit', dispose: () => { releaseToolkitRuntime(); releaseToolkitConfiguration(); return toolkit.dispose() } },
      { owner: 'spatial-links', dispose: () => args.spatialLinks?.unavailable() },
      { owner: 'web-links', dispose: () => args.webLinks?.unavailable() },
      { owner: 'web-files', dispose: () => args.webFiles?.unavailable() },
      { owner: 'metrics-listener', dispose: () => { contents.off('destroyed', closeMetrics) } },
      { owner: 'metrics', dispose: () => metrics.dispose() },
      { owner: 'theme-bootstrap', dispose: disposeThemeBootstrap },
      { owner: 'workbench-window-listener', dispose: () => { ipcMain.removeListener(WORKBENCH_WINDOW_RESPONSE, acceptWorkbenchWindow) } },
      { owner: 'control-listener', dispose: () => { ipcMain.removeListener(CONTROL_RESPONSE_CHANNEL, acceptControl) } },
      { owner: 'control-bridge', dispose: () => controlBridge.dispose() },
      { owner: 'control-server', dispose: () => control.stop() },
      { owner: 'close-ports', dispose: releaseClosePorts },
      ...args.storageRecoveryExports ? [] : [{ owner: 'storage-recovery-exports', dispose: () => storageRecoveryExports.dispose() }],
      { owner: 'execution-binding-reader', dispose: () => executionBindingTransport.dispose() },
      { owner: 'user-context', dispose: () => contextReads.dispose() },
      { owner: 'channel-metadata', dispose: () => channelMetadata?.dispose() },
      { owner: 'runtime-attachment', dispose: () => detach() },
      { owner: 'history-observations', dispose: () => historyObservations.dispose() },
      { owner: 'host-runtime-reads', dispose: () => { hostRuntimeReads.dispose(); nodePublishingReads.dispose(); meshReads.dispose(); hostRouteReads.dispose(); spaceMountReads.dispose(); sourceFileReads.dispose() } },
      { owner: 'search-reads', dispose: () => searchReads.dispose() },
      { owner: 'history-reads', dispose: () => historyReads.dispose() },
      { owner: 'conversation-reads', dispose: () => conversationReads.dispose() },
      { owner: 'resource-observation', dispose: () => releaseResourceObservation() },
      { owner: 'notifier', dispose: () => notifier.dispose() },
      { owner: 'browser-native-input', dispose: () => { browsers.onNativeInput = undefined } },
      { owner: 'browser-traffic', dispose: disposeBrowserTraffic },
      { owner: 'browser-history-retry', dispose: () => clearInterval(browserHistoryRetry) },
      { owner: 'native-chrome', dispose: () => nativeChrome.dispose() },
      { owner: 'external-browsers', dispose: () => externalBrowsers.dispose() },
      { owner: 'workbench-native-window-port', dispose: releaseNativeWindowOwner },
      { owner: 'browsers', dispose: async () => { try { browsers.dispose() } finally { await browsers.flushProfileActivity(true) } } },
      { owner: 'browser-screenshot-access', dispose: releaseScreenshotAccess },
      { owner: 'browser-feedback-preferences', dispose: disposeBrowserFeedbackPreferences },
      { owner: 'browser-agent-retirement', dispose: releaseRetiredBrowserAgents },
      { owner: 'capsule-appearance', dispose: () => { disposeCapsuleAppearance(); nativeTheme.removeListener('updated', updateCapsuleThemes); browsers.capsuleDocumentReady = undefined } },
      { owner: 'capsule-document-ipc', dispose: disposeCapsuleDocument },
      { owner: 'remote-capsule-carriers', dispose: () => remoteCapsules.dispose() },
      { owner: 'browser-input-history', dispose: () => browserInputHistory.flush() },
      { owner: 'browser-profiles', dispose: () => browserProfiles.dispose() },
      { owner: 'file-observations', dispose: () => fileObservations.dispose() },
      { owner: 'html-previews', dispose: () => htmlPreviews.dispose() },
      { owner: 'media-streams', dispose: () => mediaStreams.dispose() },
      { owner: 'book-realms', dispose: () => bookRealms.dispose() },
      { owner: 'file-sources', dispose: () => fileSources.dispose() },
      { owner: 'file-builds', dispose: () => builds.dispose() },
      { owner: 'diagram-previews', dispose: () => diagramPreviews.dispose() },
      { owner: 'html-preview-listeners', dispose: () => {
        contents.off('render-process-gone', releaseRendererResources)
        contents.off('did-start-navigation', releaseNavigatedHtmlPreviews)
      } },
      { owner: 'preview-resources', dispose: () => previewResources.dispose() },
      { owner: 'workspace-files', dispose: () => files.dispose() },
      ...channels.map(channel => ({ owner: `ipc-handler:${channel}`, dispose: () => ipcMain.removeHandler(channel) }))
    ], 'Failed to dispose Desktop IPC owners.')
  }
}

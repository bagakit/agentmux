import { isMountedTerminalMethod, parseMountedTerminalInput, parseMountedTerminalRecord } from './mounted-terminal-contract.js'
import { mountedSpawnInput, mountedSpawnReceipt } from './mounted-spawn-contract.js'
import { parseRecoveryActivityQuery, parseRecoveryActivitySnapshot } from './agent-session-recovery/activity.js'
import { parseAgentInformationInspect, parseAgentInformationInspection } from './agent-information.js'
import { parseAgentTakeoverAdvance, parseAgentTakeoverCancellation, parseAgentTakeoverCancellationResult } from './agent-takeover-cancellation.js'
import { parseRpcAgentSession, normalizeAgentInteractionRequest } from './agent-session-codec.js'
import { agentInteractionRequestTarget } from './agent-interaction-state.js'
import { parseGoalInputEpoch, parseGoalInputEpochInput } from './goal-input-epoch.js'
import { parseAgentCreationPathQuery, parseAgentCreationPathResult } from './agent-creation-path.js'
import { parseCreationInspectParams, parseCreationResolveParams } from './agent-creation-resolution.js'
import { parseCreationInspectionResult } from './agent-creation-inspection.js'
import { isStorageRecoveryMethod, parseStorageRecoveryParams, parseStorageRecoveryResult } from './storage-recovery-rpc.js'
import { isCaptureSequenceMethod, parseCaptureSequenceParams, parseCaptureSequenceResult } from './capture-sequence.js'
import { FOCUS_METHODS, parseFocusParams, parseFocusResult, type FocusMethod } from './focus-control.js'
import { parseAgentTakeoverDeliveryPage } from './agent-takeover-route.js'
import { parseAgentTakeoverDelivery, parseAgentTakeoverDeliveryResult, parseAgentTakeoverPage, type AgentTakeoverQuery } from './agent-takeover.js'
import { SPACE_LINK_METHODS, parseSpaceLinkParams, parseSpaceLinkResult, type SpaceLinkMethod } from './space-link.js'
import { isAgentPromotionMethod, parseAgentPromotionParams, parseAgentPromotionResult } from './agent-promotion.js'
import { isMeshNetworkMethod, parseMeshNetworkParams, parseMeshNetworkResult } from './mesh-network.js'
import { isNameControlMethod, parseNameControlParams, parseNameControlResult } from './name-control.js'
import { parseAgentMuxRelayInspection } from './public-rpc-relay-gateway.js'
import { parseAgentOpenDescribe, parseAgentOpenDescription } from './agent-open-contract.js'
import { agentCreationParent } from './agent-child-relation.js'
import { parseTerminalCreationRetire, parseTerminalCreationInspect, parseTerminalCreationInspection } from './terminal-creation.js'
import { isObjectAvatarMethod, parseObjectAvatarParams, parseObjectAvatarResult } from './object-avatar.js'
import { SPACE_CLOSE_METHODS, parseSpaceCloseParams, parseSpaceCloseResult, type SpaceCloseMethod } from './space-close.js'
import { parseFileMutationWatchParams, parseFileMutationWatchOpening } from './public-rpc-file-mutations.js'
import { parseTailcatConfigurationParams, parseTailcatConfigurationResult } from './public-rpc-tailcat-configuration.js'
import { parseTerminalControl, parseTerminalControlResult, parseTerminalControlInspect, parseTerminalControlInspection } from './terminal-control.js'
import { parseFileStatParams, parseFileStatResult, parseFileMkdirParams, parseFileMkdirResult, parseFileMutationInspectParams, parseFileMutationInspectResult, parseFileMoveParams, parseFileMoveResult, parseFileDeleteParams, parseFileDeleteResult, parseFileDeleteSnapshotsParams, parseFileDeleteSnapshotsResult } from './public-rpc-file-path.js'
import { parseGoalActivityHistoryParams, parseGoalActivityHistoryResult } from './goal-activity-history.js'
import { parseNotesStorageParams, parseNotesStorageInspection, parseNotesStorageOperationInspection } from './public-rpc-notes-storage.js'
import { parseAgentConfigurationInspect, parseAgentConfigurationInspection, parseAgentConfigurationReceipt, parseAgentConfigurationSet } from './agent-configuration.js'
import { parsePostureInspect, parsePostureSet, parsePostureInspection, parsePostureSetResult } from './agent-posture.js'
import { parseTerminalInspection, parseTerminalTarget, parseTerminalListParams, parseTerminalListResult } from './terminal-observation.js'
import { parseProviderCatalogQuery, parseProviderCatalogObservation, parseProviderProbeQuery, parseProviderProbeObservation } from './public-rpc-provider-catalog.js'
import { parseSpaceMemberParams } from './space-member-codec.js'
import { parseHostedRuntimeOwnerIdentity } from './hosted-value.js'
import { hostedSessionProjection, hostedSessionIds } from './hosted-session-summary.js'
import { HOST_ROUTE_METHODS, parseHostRouteResult } from './host-route.js'
import { parseFolderSpaceRegisterInput, parseFolderSpaceReceipt, parseFolderDirectoryInspectInput, parseFolderDirectoryInspection } from './space-folder.js'
import { parseAgentExecutionReference } from './errors.js'
import { isSpaceAuthorityMethod, parseSpaceAuthorityParams, parseSpaceSnapshot } from './space-authority.js'
import { parseNodeLocateParams, parseNodeLocateResult } from './node-locator.js'
import { isNodePublishingMethod, parseNodePublishingParams, parseNodePublishingResult } from './node-publishing.js'
import { parseAgentSessionTierResult, type AgentSessionTierInput, parseAgentSessionRecordInspection, parseAgentSessionRecordReceipt, type AgentSessionRecordInput, type AgentSessionRecordDeleteInput } from './agent-session-record.js'
import { parseAgentSessionUsagePage, type AgentSessionUsageInput } from './agent-session-usage.js'
import { parseSignedMessage, parseFederatedThread, parseSignedDispatchEvent, assertSignedDispatchLineage, parseRecipientInboxReceipt, parseMessageApprovalCandidate } from './agent-message-federation.js'
import { verifyAgentMessageInboxReceipt } from './agent-creation-authority.js'
import { parseConversationSnapshotResult, type ConversationSnapshotInput, type ConversationSnapshotReleaseInput } from './conversation-snapshot.js'
import { isImageMethod, parseImageParams, parseImageResult } from './public-rpc-image.js'
import { parseAgentStopInspection, type AgentMuxAgentStopIdentity } from './agent-stop-receipt.js'
import { isMoteDialogueMethod, parseMoteDialogueParams, parseMoteDialogueResult } from './mote/dialogue.js'
import { parseCreationContinueParams, parseCreationContinueResult } from './agent-creation-continue.js'
import { parseMessageFieldPage, validateMessageFieldRead } from './agent-message-field.js'
import { parseMessageParticipantSelection, messageHasParticipant } from './agent-message-query.js'
import { parseAgentExecutionCreate, parseAgentExecutionBinding, parseAgentExecutionInspection, parseAgentExecutionBindingObservation } from './public-rpc-agent-execution.js'
import { parseAgentInputResourceRead, parseAgentInputResourceResult } from './agent-input-resource.js'
import { parseAgentInputJournalCut } from './agent-input-conversation.js'
import { parseGoalParticipationConfirm } from './goal-participation.js'
import { parseTerminalRecoveryInput, parseTerminalRecoveryResult } from './terminal-recovery.js'
import { isAgentProgressMethod, parseAgentProgressParams, parseAgentProgressResult } from './agent-progress.js'
import { parseAgentAutomationTarget, parseAgentAutomationInspection } from './agent-automation.js'
import { parseMobileSnapshotRead, parseMobileSnapshotReceipt, parseMobileSnapshotResult, parseMobileSnapshotRevoke,
  parseMobileSnapshotShare, parseMobileSnapshotWithdrawal } from './mobile-web-codec.js'
import { isMobileAssetsMethod, parseMobileAssetsParams, parseMobileAssetsResult, parseMobileWebReportParams, parseMobileWebReportReceipt } from './mobile-web-codec.js'
import { parseExternalConversationReceipt } from './external-conversation.js'
import { isAgentLearningMethod, parseAgentLearningParams, parseAgentLearningResult } from './agent-learning.js'
import { isAutomationMethod, parseAutomationParams, parseAutomationResult } from './automation.js'
import { isAutomationHookMethod, parseAutomationHookParams, parseAutomationHookResult } from './automation-hooks.js'
import { parseContextAccessQuery, parseContextAccessResult } from './context/access.js'
import { isUserContextMethod, parseUserContextParams, parseUserContextResult } from './context/amux.js'
import { isMoteChatMethod, parseMoteChatParams, parseMoteChatResult } from './mote/chat-codec.js'
import { parseCapsuleInputRequest, parseCapsuleInputResult } from './capsule-input.js'
import { isCapsuleMethod, parseCapsuleRpcParams, parseCapsuleRpcResult } from './capsule.js'
import { isCapsuleRuntimeMethod, parseCapsuleRuntimeResult } from './capsule-runtime.js'
import { parseFileImportParams, parseFileImportResult } from './public-rpc-file-import.js'
import { parseBroadcastReceipt, normalizeBroadcastInput } from './agent-message-broadcast.js'
import { parseMessageEventsPage } from './agent-message-events.js'
import { createAgentInputContextCaptureRecord, parseAgentInputContextCaptureReference, parseAgentInputContextCaptureRead } from './agent-input-context-capture.js'
import { agentInputGuidance, parseAgentInputSubmit } from './agent-input-submit.js'
import { composeAgentPrompt } from './agent-outbound-message.js'
import { isMessageNotificationInput, validateMessageNotification } from './agent-message-notification.js'
import { agentDiscoveryActivity } from './agent-discovery.js'
import { parseTerminalFrontend } from './agent-terminal-frontend.js'
import { noteContentInCatalogScope } from './notebook-observation.js'
import { parseFileShareParams, parseFileShareResult, parseFileShareInspectParams, parseFileShareInspectResult, parseFileShareUndoParams, parseFileShareUndoResult } from './public-rpc-file-share.js'
import { isApplicationAccessMethod, parseApplicationAccessParams, parseApplicationAccessResult } from './application-access.js'
import { parseAgentInputChangesPage } from './agent-input-changes.js'
import { parseAgentInputMailboxPage } from './agent-input-mailbox-codec.js'
import { parseRuntimeDiagnostics } from './runtime-observation-codec.js'
import { parseRuntimeV8ProfileInput, parseRuntimeV8ProfileResult } from './runtime-v8-profile.js'
import { parseRuntimeNetworkSnapshot } from './runtime-network.js'
import { parseAgentContinuityControlInput, parseAgentContinuityControlResult } from './agent-session-recovery/control-contract.js'
import { parseConversationLandmarkPage, parseConversationLandmarkQuery, parseConversationLandmarkWritePage, parseConversationLandmarkWrite } from './conversation-landmarks.js'
import { isMoteConnectionMethod, parseMoteConnectionParams, parseMoteConnectionResult } from './mote/connection-codec.js'
import { parseConversationViewReleaseResult, parseConversationCheckpointPage, parseConversationChangesPage, parseConversationWatchOpening } from './conversation-changes.js'
import { parseAgentMuxSearchInput, parseAgentMuxSearchPage } from './search-codec.js'
import { isConnectionMethod, parseConnectionParams, parseConnectionResult } from './connections-codec.js'
import { parseConversationReadPage } from './conversation.js'
import { parsePromptSubmissionRecord } from './prompt-submission-record.js'
import { parseAgentInputSubmissionReceipt as inputReceipt } from './agent-input-receipt-codec.js'
import { parseMoteInputObservation, moteInputMember } from './mote/input.js'
import { isGoalDelegationMethod } from './goal-delegation-methods.js'
import { parseGoalPlanPeerRequest } from './goal-plan-proof.js'
import { parseGoalDelegationParams, parseGoalDelegationRpcResult, parseGoalPlanDiscovery } from './goal-delegation.js'
import { isMoteAvatarWriteMethod, parseMoteAvatarWriteParams, parseMoteAvatarWriteResult } from './mote/avatar-write.js'
import { isMoteAvatarSeriesMethod, parseMoteAvatarSeriesParams, parseMoteAvatarSeriesResult } from './mote/avatar-series.js'
import { parseDiagnosticEvidenceResult } from './diagnostic-evidence-codec.js'
import { parseControlEndpointState } from './control-endpoint-state.js'
import { noteProvenanceResourceKey } from './note-provenance.js'
import type { NoteResource } from './notebook-catalog.js'
import { parseControlDemandActivity } from './control-codec.js'
import { parseDeliveryAttemptLookup, parseDeliveryFailure } from './delivery-attempt.js'
import { agentInputDeliveryKey, isHumanPromptAdmission, validateAgentInputWaitRef, type AgentInputSubmissionReceipt } from './agent-input-wait.js'

import { parseFileUploadIdentity, parseFileUploadParams, parseFileUploadResult } from './public-rpc-files.js';

import { isDeepStrictEqual } from 'node:util'
import { homeZoneId } from './space-identity.js'
import { projectTopicZoneId, isProjectTopic } from './project-topic.js'
import { projectTopicMaterials } from './project-topic-address.js'
import { assertAgentMuxSpatialGraph } from './spatial-graph.js'
import { normalizeAgentTimelineMutation } from './session-timeline.js'
import { normalizeSessionHistoryPage, sessionHistoryWithoutMetrics } from './session-history.js'
import { parseAgentContextParams } from './agent-context.js'
import { parseConnectionOffer } from '@agentmux/relay/offer'
import { normalizeMessageChannel } from './message-origin.js'
import { normalizeOperationDevice } from './operation-device.js'
import { parseNotebookGraph, parseNoteContentObservation, parseNotebookObservationParams } from './notebook-observation.js'
import { parseNoteTitleInspection } from './note-title.js'
import { parseNoteCorpusParams, parseNoteCorpusResult } from './note-corpus.js'
import { parseNotebookResolveParams, parseNotebookResolveResult } from './note-links.js'
import { inspectNotebook, isNotebookAddressId, notebookFingerprint, parseNotebookCopy, parseNotebookState } from './notebook-catalog.js'
import { isTopicMethod, parseTopicParams, parseTopicResult } from './public-rpc-topics.js'
import { isFileMethod, parseFileHistoryParams, parseFileHistoryResult, parseFileCreateParams, parseFileCreateResult, parseFileWriteParams, parseFileWriteResult, parseFileRestoreParams, parseFileRestoreResult, parseFileUndoParams, parseFileUndoResult, parseFileReadParams, parseFileReadResult, parseFileListParams, parseFileListResult } from './public-rpc-files.js'
import { isGitMethod, parseGitParams, parseGitResult } from './public-rpc-git.js'
import { parseAppScrollRequest, parseAppScrollResult, isAppPermissionMethod, parseAppPermissionParams, parseAppPermissionResult } from './app-permission.js'
import { isAppCaptureMethod, parseAppCaptureParams, parseAppCaptureResult } from './app-capture.js'
import { isAppWindowMethod, parseAppWindowPage, parseAppWindowParams } from './public-rpc-windows.js'
import { isScheduleMethod, parseScheduleRpcParams, validateScheduleRpcResult } from './public-rpc-schedules.js'
import { isNativeDesktopMethod, parseNativeDesktopParams, parseNativeDesktopResult } from './public-rpc-native-desktop.js'
import { parseAgentNativeSessionConfirmation } from './agent-native-session-confirmation.js'
import { parseAgentNativeResumeSource } from './agent-native-sessions.js'
import { parseNativeHistoryParams, parseNativeHistoryResult, parseNativeHistoryResourceParams, parseNativeHistoryResourceResult } from './public-rpc-native-history.js'
import { parseNameChangeRecord } from './display-label.js'
import { AgentMuxError, parseAgentMuxStorageFailure } from './errors.js'
import { parseAgentSessionHistoryReadPage, type AgentSessionHistoryReadInput } from './session-history-reader.js'
import { parseSessionHistoryResourceResult, type AgentSessionHistoryResourceParams } from './session-history-resource.js'
import { parseHostedBootstrap } from './hosted-value.js'
import { normalizeInteractionOperationReceipt, normalizeAgentSession, normalizeSessionHistoryMetadata, parseAgentCreationFact } from "./agent-session-codec.js";
import { parseGoalApprovalSelection } from './goal-approval.js'
import { agentInteractionResponseUnavailableReason } from './agent-interaction-state.js'
import { validateAgentMuxMessageEnvelope } from './agent-global-message-queue.js'
import { agentPromptInputId, validateAgentPromptAdmissionIntent, validateAgentPromptCondition, validateAgentPromptInputKey } from './agent-prompt-condition.js'
import { resolveAgentSessionId } from './agent-session-id.js'
import { assertDispatchEventKind, assertDispatchMessage } from './agent-handoff.js'
import { isAgentDeliveryState } from './agent-message.js'
import { parseRpcControlResult, rpcRecord } from './rpc-business-codec.js'
import { isAgentMuxRpcMethod, type AgentMuxRpcCredentials, type AgentMuxRpcMethod } from './public-rpc.js'
import { isAgentMuxRpcDeviceMethod, parseAgentMuxRpcDeviceParams, parseAgentMuxRpcDeviceResult } from './public-rpc-device.js'
import { isHostSettingsMethod, parseHostSettingsParams, parseHostSettingsResult } from './public-rpc-host-settings.js'
import { isTailcatKeyMethod, parseTailcatKeyParams, parseTailcatKeyResult } from './public-rpc-tailcat-key.js'
import { isHostMaintenanceMethod, parseHostMaintenanceParams, parseHostMaintenanceResult } from './public-rpc-host-maintenance.js'
import { parseAgentCapabilities, validateAgentPromptExecutionCapability } from './agent-capabilities-codec.js'

const fail = (): never => { throw new AgentMuxError('Core RPC result is malformed or belongs to another object.', 'CONTROL_PROTOCOL_ERROR') }
const record = (value: unknown, fields?: readonly string[]) => rpcRecord(value, fields, 'CONTROL_PROTOCOL_ERROR')
function string(value: unknown, nullable = false): void {
  if (nullable && value === null) return
  if (typeof value !== 'string' || !value || /[\0\r\n]/u.test(value)) fail()
}
function text(value: unknown): void { if (typeof value !== 'string') fail() }
function count(value: unknown, nullable = false): void { if (!(nullable && value === null) && (!Number.isSafeInteger(value) || (value as number) < 0)) fail() }
function timestamp(value: unknown): void { if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail() }
function bool(value: unknown): void { if (typeof value !== 'boolean') fail() }
function member(value: unknown, values: readonly unknown[]): void { if (!values.includes(value)) fail() }
function array(value: unknown, consume: (item: unknown) => void): void { if (!Array.isArray(value)) return fail(); for (const item of value) consume(item) }

function runRef(value: unknown): Record<string, unknown> { const run = record(value, ['runId']); string(run.runId); return run }
function issues(value: unknown, source = false): void {
  array(value, item => { const issue = record(item, source ? ['source', 'code', 'message', 'recovery'] : ['code', 'message', 'recovery'])
    string(issue.code); text(issue.message); string(issue.recovery); if (source) string(issue.source) })
}
/** Prefix admission belongs to the service's full durable set. The client only
 * verifies that its canonical answer can be the exact requested identity. */
export function rpcSessionTargetMatches(selector: unknown, actual: string, credentials?: AgentMuxRpcCredentials): boolean {
  const expected = selector === 'self' ? credentials?.agentSessionId : selector
  if (typeof expected !== 'string' || !expected) return false
  try { return resolveAgentSessionId(expected, [actual]) === actual } catch { return false }
}
/** Host bootstrap is a read projection of the original SDK, never a new registry. */
export function parseRpcHostedBootstrap(value: unknown, input: {sessions?: unknown; agentSessionIds?: unknown} = {}): Record<string, unknown> {
  const p = parseHostedBootstrap(value, hostedSessionProjection(input.sessions), hostedSessionIds(input.agentSessionIds)) as unknown as Record<string, unknown>
  array(p.sessions, session => parseRpcAgentSession(session))
  array(p.catalog, item => { const entry = record(item)
    for (const key of ['id', 'label', 'executable', 'expectedProcess']) string(entry[key])
    validateAgentPromptExecutionCapability(record(entry.capabilities).promptExecution); array(entry.launchOptions, option => record(option))
  })
  return p
}
function status(value: unknown, expected?: ReturnType<typeof normalizeAgentSession>, routed = false): void {
  const p = record(value, [...(routed ? ['routeHostId', 'lastActivity'] : []), 'session', 'run', 'runReplacement', 'capabilities', 'observation', 'interactionResponseUnavailableReason']), session = parseRpcAgentSession(p.session)
  if (routed && !isDeepStrictEqual(p.lastActivity, agentDiscoveryActivity(session))) fail()
  const responseReason = session.pendingInteraction && agentInteractionResponseUnavailableReason(session.pendingInteraction)
  if (p.interactionResponseUnavailableReason !== (responseReason || undefined)) fail()
  const run = record(p.run)
  if (run.runId !== session.run.runId || run.agentSessionId !== session.agentSessionId || run.kind !== 'agent' ||
    run.providerId !== session.providerId || run.executorId !== session.executorId || run.workspacePath !== session.workspacePath) fail()
  if (expected && (session.agentSessionId !== expected.agentSessionId || session.run.runId !== expected.run.runId)) fail()
  member(run.state, ['running', 'exited', 'interrupted'])
  if (p.runReplacement !== undefined) {
    if (run.state === 'running') fail()
    member(p.runReplacement, ['none', 'pending', 'unknown'])
  }
  for (const key of ['pid', 'cols', 'rows']) count(run[key], true)
  for (const key of ['observedAt', 'latestOutputBytes']) count(run[key])
  count(run.acceptedInputBytes, true)
  parseAgentCapabilities(p.capabilities)
  const observation = record(p.observation)
  if (observation.process !== run.state) fail()
  member(observation.semantic, ['active', 'idle', 'awaiting-input', 'unknown', 'unsupported'])
  member(observation.readiness, ['ready', 'pending', 'unknown']); string(observation.source)
  count(observation.observedAt); bool(observation.stale)
  if (observation.reason !== undefined) {
    member(observation.reason, ['activity-stale', 'activity-unconfirmed'])
    if (observation.semantic !== 'unknown' || observation.process !== 'running') fail()
  }
  if (observation.mainSession !== undefined) {
    const main = record(observation.mainSession, ['semantic', 'source', 'observedAt', 'nativeTurnId'])
    member(main.semantic, ['active', 'idle', 'awaiting-input', 'unknown', 'unsupported']); string(main.source); count(main.observedAt)
    if (main.nativeTurnId !== undefined) string(main.nativeTurnId)
  }
  if (observation.subagentSessions !== undefined && !isDeepStrictEqual(observation.subagentSessions, session.nativeSubagents)) fail()
  if (observation.lastKnownActivity !== undefined) {
    if (observation.reason === undefined) fail()
    const last = record(observation.lastKnownActivity, ['state', 'source', 'observedAt'])
    member(last.state, ['working', 'waiting', 'blocked', 'done', 'error'])
    member(last.source, ['native-hook', 'native-transcript', 'native-rpc', 'acp']); count(last.observedAt)
  }
}
function role(value: unknown): Record<string, unknown> {
  const binding = record(value, ['role', 'agentSessionId', 'workspacePath', 'providerId', 'registeredAt'])
  for (const key of ['role', 'agentSessionId', 'workspacePath', 'providerId']) string(binding[key])
  count(binding.registeredAt); return binding
}
function delivery(value: unknown): void {
  const p = record(value, ['state', 'at', 'reason']); if (!isAgentDeliveryState(p.state)) fail(); count(p.at)
  if (p.reason !== undefined) text(p.reason)
}
function notificationStatus(value: unknown, envelope: ReturnType<typeof validateAgentMuxMessageEnvelope>, notificationId?: string): void {
  const p = record(value)
  if (notificationId !== undefined) {
    const selected = record(p.notification)
    if (selected.notificationId !== notificationId) fail()
    if (selected.state === 'unassociated') {
      record(selected, ['state', 'notificationId', 'reason'])
      if (selected.reason !== 'notification-not-associated' || p.deliveryMode !== undefined && p.deliveryMode !== 'reference') fail()
      return
    }
  }
  if (p.deliveryMode === 'outbox') { if (p.notification !== undefined || !p.provenance) fail(); return }
  if (p.deliveryMode === undefined) { if (p.notification !== undefined) fail(); return }
  if (p.deliveryMode !== 'reference' || envelope.sender.kind !== 'agent-session' || envelope.recipient.kind !== 'agent-session' || !envelope.recipientRunId) fail()
  const status = record(p.notification, ['state', 'notificationId', 'key', 'reason', 'mode', 'preparedAt', 'resultRecordedAt', 'automatic', 'handledAt'])
  if (status.state === 'inbox-only') {
    record(status, ['state']); string(envelope.senderRuntimeId); string(envelope.recipientRuntimeId)
    return
  }
  if (status.handledAt !== undefined) count(status.handledAt)
  if (status.state === 'automatic-settled') { record(status, ['state', 'handledAt']); return }
  member(status.state, ['pending', 'submitted', 'unconfirmed', 'not-applied'])
  // The automatic path describes only a reference still waiting for one, never a prepared notice.
  if (status.automatic !== undefined && (member(status.automatic, ['idle-queue', 'turn-end', 'none']), status.state !== 'pending' || status.key !== undefined)) fail()
  if ((status.notificationId === undefined) !== (status.key === undefined) || status.state !== 'pending' && status.key === undefined) fail()
  if (status.key !== undefined) {
    const key = validateAgentPromptInputKey(status.key); string(status.notificationId)
    if (key.kind !== 'prompt' || key.submissionId !== status.notificationId || key.submissionId === envelope.messageId ||
        key.agentSessionId !== envelope.recipientSessionId) fail()
    member(status.mode, ['idle', 'steer']); count(status.preparedAt, true); count(status.resultRecordedAt, true)
    if (status.state === 'pending' && status.resultRecordedAt !== null) fail()
  } else if (status.mode !== undefined || status.preparedAt !== undefined || status.resultRecordedAt !== undefined) fail()
  if (status.reason !== undefined) text(status.reason)
}
function message(value: unknown, notificationId?: string): ReturnType<typeof validateAgentMuxMessageEnvelope> {
  const p = record(value); count(p.sequence); delivery(p.delivery)
  const envelope = validateAgentMuxMessageEnvelope(p.envelope)
  notificationStatus(p, envelope, notificationId)
  if (p.provenance !== undefined) {
    const packet = parseSignedMessage({ envelope, execution: 'default', sourceChannel: p.sourceChannel, provenance: p.provenance })
    const transport = record(p.transport, ['state', 'targetRuntimeId'])
    member(transport.state, ['outbox', 'received']); if (transport.targetRuntimeId !== envelope.recipientRuntimeId || (p.deliveryMode === 'outbox') !== (transport.state === 'outbox')) fail()
    if (p.peerInbox !== undefined) { if (p.deliveryMode !== 'outbox') fail(); verifyAgentMessageInboxReceipt(parseRecipientInboxReceipt(p.peerInbox, packet)) }
    if (p.recipientInbox !== undefined) { if (p.deliveryMode !== 'reference') fail(); verifyAgentMessageInboxReceipt(parseRecipientInboxReceipt(p.recipientInbox, packet)) }
  }
  if (p.promptCondition !== undefined && p.promptCondition !== null) validateAgentPromptCondition(p.promptCondition)
  return envelope
}
function dispatch(value: unknown, params: Record<string, unknown>): void {
  const p = record(value, ['sourceMessageId', 'ownerAgentSessionId', 'workerAgentSessionId', 'ownerRuntimeId', 'workerRuntimeId', 'threadId', 'openedAt', 'originAwaits', 'events'])
  if (p.sourceMessageId !== params.sourceMessageId) fail()
  for (const key of ['sourceMessageId', 'ownerAgentSessionId', 'workerAgentSessionId', 'threadId']) string(p[key])
  if (p.ownerRuntimeId !== undefined) string(p.ownerRuntimeId); if (p.workerRuntimeId !== undefined) string(p.workerRuntimeId)
  count(p.openedAt); bool(p.originAwaits)
  array(p.events, value => { const event = record(value, ['kind', 'replyMessageId', 'at', 'authority']); assertDispatchEventKind(event.kind); string(event.replyMessageId); count(event.at)
    if (event.authority !== undefined) { const authority = parseSignedDispatchEvent(event.authority); if (authority.kind !== event.kind || authority.replyMessageId !== event.replyMessageId || authority.at !== event.at) fail() }
  })
  if (params.replyMessageId !== undefined && !(p.events as Array<Record<string, unknown>>).some(event => event.replyMessageId === params.replyMessageId && event.kind === params.kind)) fail()
}
function dispatchObservation(value: unknown, params: Record<string, unknown>): void {
  const p = record(value, ['dispatch', 'source', 'replies', 'identityDiagnostics', 'hostId', 'remoteSource'])
  string(p.hostId); if (params.hostId !== undefined && p.hostId !== params.hostId) fail()
  dispatch(p.dispatch, params)
  const supervision = p.dispatch as Record<string, unknown>, source = message(p.source)
  const participant = parseMessageParticipantSelection(params)
  if (participant && !messageHasParticipant(source, participant.participantSessionId, participant.participantRuntimeId)) fail()
  const packet = (value: unknown) => { const original = record(value); return parseSignedMessage({ envelope: original.envelope, execution: original.execution, sourceChannel: original.sourceChannel, provenance: original.provenance }) }
  if (p.remoteSource !== undefined) verifyAgentMessageInboxReceipt(parseRecipientInboxReceipt(p.remoteSource, packet(p.source)))
  if (source.messageId !== supervision.sourceMessageId || source.senderSessionId !== supervision.ownerAgentSessionId ||
    source.recipientSessionId !== supervision.workerAgentSessionId || source.threadId !== supervision.threadId || source.senderRuntimeId !== supervision.ownerRuntimeId || source.recipientRuntimeId !== supervision.workerRuntimeId) fail()
  const events = supervision.events as Array<Record<string, unknown>>
  const envelopes = new Map<string, ReturnType<typeof validateAgentMuxMessageEnvelope>>()
  array(p.replies, value => {
    const reply = message(value), entry = value as Record<string, unknown>
    const admitted = reply.recipientRunId === null && entry.promptCondition
      ? { ...reply, recipientRunId: validateAgentPromptCondition(entry.promptCondition).expectedRun.runId } : reply
    assertDispatchMessage(admitted)
    if (envelopes.has(reply.messageId) || reply.messageId === source.messageId || reply.threadId !== source.threadId ||
      !(reply.senderSessionId === supervision.ownerAgentSessionId && reply.recipientSessionId === supervision.workerAgentSessionId ||
        reply.senderSessionId === supervision.workerAgentSessionId && reply.recipientSessionId === supervision.ownerAgentSessionId)) fail()
    if (supervision.ownerRuntimeId !== undefined && !(reply.senderRuntimeId === supervision.ownerRuntimeId && reply.recipientRuntimeId === supervision.workerRuntimeId || reply.senderRuntimeId === supervision.workerRuntimeId && reply.recipientRuntimeId === supervision.ownerRuntimeId)) fail()
    envelopes.set(reply.messageId, reply)
  })
  // Order is the original journal order, not an event/reply positional join.
  // Every actual reply must reach this exact source; dangling/cyclic chains fail.
  const rooted = new Set([source.messageId])
  for (const reply of envelopes.values()) {
    const path = new Set<string>()
    let current = reply
    while (!rooted.has(current.messageId)) {
      if (path.has(current.messageId) || current.replyTo === null) return fail()
      path.add(current.messageId)
      if (rooted.has(current.replyTo)) break
      const parent = envelopes.get(current.replyTo)
      if (!parent) return fail()
      current = parent
    }
    for (const id of path) rooted.add(id)
  }
  for (const event of events) {
    const reply = envelopes.get(String(event.replyMessageId)), cleanup = event.kind === 'cleanup'
    if (!reply || reply.replyTo !== source.messageId ||
      reply.senderSessionId !== (cleanup ? supervision.ownerAgentSessionId : supervision.workerAgentSessionId) ||
      reply.recipientSessionId !== (cleanup ? supervision.workerAgentSessionId : supervision.ownerAgentSessionId)) fail()
    if (event.authority !== undefined) {
      const original = (p.replies as unknown[]).find(value => (value as { envelope: { messageId: string } }).envelope.messageId === event.replyMessageId)
      assertSignedDispatchLineage(packet(p.source), packet(original), parseSignedDispatchEvent(event.authority))
    }
  }
  array(p.identityDiagnostics, value => {
    const diagnostic = record(value, ['agentSessionId', 'runId', 'code', 'message'])
    string(diagnostic.agentSessionId); string(diagnostic.runId); text(diagnostic.message)
    member(diagnostic.code, ['DISPATCH_IDENTITY_UNAVAILABLE', 'AGENT_SESSION_STORE_READ_UNCONFIRMED'])
    if (diagnostic.agentSessionId !== supervision.ownerAgentSessionId && diagnostic.agentSessionId !== supervision.workerAgentSessionId) fail()
  })
}
function dispatchPage(value: unknown, params: Record<string, unknown>): void {
  const p = record(value, ['hostId', 'participantSessionId', 'dispatches', 'nextSourceMessageId'])
  string(p.hostId); string(p.participantSessionId)
  if (params.hostId !== undefined && p.hostId !== params.hostId ||
    params.participantSessionId !== undefined && p.participantSessionId !== params.participantSessionId) fail()
  const sources = new Set<unknown>()
  array(p.dispatches, value => {
    const item = record(value)
    dispatch(item, { sourceMessageId: item.sourceMessageId })
    if (sources.has(item.sourceMessageId) || item.ownerAgentSessionId !== p.participantSessionId && item.workerAgentSessionId !== p.participantSessionId) fail()
    if (params.participantRuntimeId !== undefined && !(item.ownerAgentSessionId === p.participantSessionId &&
      (item.ownerRuntimeId === undefined || item.ownerRuntimeId === params.participantRuntimeId) || item.workerAgentSessionId === p.participantSessionId &&
      (item.workerRuntimeId === undefined || item.workerRuntimeId === params.participantRuntimeId))) fail()
    sources.add(item.sourceMessageId)
  })
  if (p.nextSourceMessageId !== null) {
    string(p.nextSourceMessageId)
    if (!(p.dispatches as Array<Record<string, unknown>>).length || p.nextSourceMessageId !== (p.dispatches as Array<Record<string, unknown>>).at(-1)!.sourceMessageId) fail()
  }
}
function activity(value: unknown): void {
  array(value, item => { const p = record(item, ['goalId', 'id', 'kind', 'message', 'createdAt', 'actorId', 'operationId', 'nameChangeId']); string(p.goalId); parseControlDemandActivity(p) })
}

/** Finite native DTO consumption. Existing Session, message, Goal and catalog
 * codecs retain their authority; this boundary does not derive Runtime facts. */
export function parseRpcNativeResult(method: AgentMuxRpcMethod, value: unknown, params: unknown,
  credentials?: AgentMuxRpcCredentials): Record<string, unknown> {
  try {
    if (method === 'agent.recovery.activity') return parseRecoveryActivitySnapshot(value, parseRecoveryActivityQuery(params).hostId)
    if (Object.hasOwn(FOCUS_METHODS, method)) return parseFocusResult(method as FocusMethod, value, parseFocusParams(method as FocusMethod, params)) as unknown as Record<string, unknown>
    if (isNameControlMethod(method)) return parseNameControlResult(method, value, parseNameControlParams(method, params)) as unknown as Record<string, unknown>
    if (method === 'space.member.call') {
      const input = parseSpaceMemberParams(method, params)
      if (input.call.method === 'runtime.owner.identity') {
        const p = record(value, ['owner']), owner = parseHostedRuntimeOwnerIdentity(p.owner)
        if (owner.runtimeId !== input.target.runtimeId) fail()
        return p
      }
      return parseRpcNativeResult(input.call.method, value, input.call.params, credentials)
    }
    if (Object.hasOwn(HOST_ROUTE_METHODS, method)) return parseHostRouteResult(method as keyof typeof HOST_ROUTE_METHODS, value) as Record<string, unknown>
    if (method === 'agent.takeover.deliver' || method === 'agent.takeover.deliver.inspect') return parseAgentTakeoverDeliveryResult(value, parseAgentTakeoverDelivery(params)) as unknown as Record<string, unknown>
    if (method === 'agent.takeover.advance') return parseRpcControlResult('agent.open', value, parseAgentTakeoverAdvance(params).request)
    if (method === 'agent.takeover.cancel' || method === 'agent.takeover.cancel.inspect') return parseAgentTakeoverCancellationResult(value, parseAgentTakeoverCancellation(params)) as unknown as Record<string, unknown>
    if (isMountedTerminalMethod(method))
      return parseMountedTerminalRecord(value, parseMountedTerminalInput(method, params), credentials?.agentSessionId)
    if (method === 'agent.spawn.mounted' || method === 'agent.spawn.mounted.inspect')
      return mountedSpawnReceipt(value, mountedSpawnInput(params, method === 'agent.spawn.mounted.inspect'), credentials?.agentSessionId)
    if (method === 'agent.creation.path') return parseAgentCreationPathResult(value, parseAgentCreationPathQuery(params), credentials?.agentSessionId) as unknown as Record<string, unknown>
    if (method === 'agent.creation.inspect' || method === 'agent.creation.resolve') return parseCreationInspectionResult(value, method === 'agent.creation.resolve' ? parseCreationResolveParams(params) : parseCreationInspectParams(params)) as unknown as Record<string, unknown>
    if (method === 'agent.creation.continue') return parseCreationContinueResult(value, parseCreationContinueParams(params)) as unknown as Record<string, unknown>
    if (method === 'agent.execution.watch') return parseAgentExecutionBindingObservation(value, parseAgentExecutionBinding(params).bindingId) as unknown as Record<string, unknown>
    if (method === 'agent.execution.binding' || method === 'agent.execution.rejoin') {
      const { recoverProject: _action, ...input } = parseAgentExecutionBinding(params, { associationView: method === 'agent.execution.binding', projectRecovery: method === 'agent.execution.rejoin' })
      if (method === 'agent.execution.binding' && value === null) return value as unknown as Record<string, unknown>
      return parseAgentExecutionInspection(value, input) as unknown as Record<string, unknown>
    }
    if (method === 'agent.execution.continue') {
      const input = parseAgentExecutionReference(params), result = record(value, ['session', 'execution'])
      const session = parseRpcAgentSession(result.session), execution = parseAgentExecutionInspection(result.execution, { bindingId: input.bindingId, agentSessionId: input.agentSessionId })
      if (session.agentSessionId !== input.agentSessionId || session.creation?.createOperationId !== input.createOperationId ||
          session.toolExecution?.bindingId !== input.bindingId || execution.continuation?.createOperationId !== input.createOperationId) fail()
      return { session, execution }
    }
    if (method === 'agent.execution.admit') {
      const input = parseAgentExecutionCreate(params), result = parseAgentExecutionReference(value)
      if (result.bindingId !== input.bindingId || result.agentSessionId !== input.agent.agentSessionId || result.createOperationId !== input.agent.createOperationId) fail()
      return result
    }
    if (method === 'agent.execution.create') {
      const input = parseAgentExecutionCreate(params), result = record(value, ['session', 'execution'])
      const session = parseRpcAgentSession(result.session)
      const execution = parseAgentExecutionInspection(result.execution, { bindingId: input.bindingId, agentHostId: input.agentHostId,
        resourceHostId: input.resourceHostId, agentSessionId: input.agent.agentSessionId, resourceWorkspacePath: input.resourceWorkspacePath })
      if (!isDeepStrictEqual(execution.agentRoute, input.agentRoute) || !isDeepStrictEqual(execution.resourceRoute, input.resourceRoute) ||
          session.agentSessionId !== input.agent.agentSessionId || session.creation?.createOperationId !== input.agent.createOperationId ||
          session.executorId !== input.agent.executorId || session.workspacePath !== input.agent.workspacePath ||
          !isDeepStrictEqual(session.toolExecution, { bindingId: input.bindingId, resourceHostId: input.resourceHostId,
            resourceRuntimeId: input.resourceRuntimeId, workspacePath: input.resourceWorkspacePath })) fail()
      return { session, execution }
    }
    if (method === 'agent.execution.inspect') {
      if (value === null) return value as unknown as Record<string, unknown>
      const input = record(params), p = record(value, ['bindingId', 'streamGeneration', 'nativeRequestId', 'payloadDigest', 'payloadBytes', 'phase', 'revision', 'outcome', 'resultDigest', 'resultBytes'])
      string(p.bindingId); string(p.streamGeneration)
      if (!(typeof p.nativeRequestId === 'string' || typeof p.nativeRequestId === 'number' && Number.isSafeInteger(p.nativeRequestId)) ||
          p.bindingId !== input.bindingId || p.streamGeneration !== input.streamGeneration || p.nativeRequestId !== input.nativeRequestId) fail()
      const digest = (item: unknown) => { if (typeof item !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(item)) fail() }
      digest(p.payloadDigest); count(p.payloadBytes); count(p.revision)
      if (p.revision === 0) fail()
      member(p.phase, ['prepared', 'dispatched', 'completed', 'unknown'])
      if (p.outcome !== (p.phase === 'prepared' ? 'not-dispatched' : p.phase === 'completed' ? 'response-recorded' : 'unknown')) fail()
      if (p.phase === 'completed') { digest(p.resultDigest); count(p.resultBytes) }
      else if (p.resultDigest !== null || p.resultBytes !== null) fail()
      return p
    }
    if (isMobileAssetsMethod(method)) return parseMobileAssetsResult(method, value, parseMobileAssetsParams(method, params)) as unknown as Record<string, unknown>
    if (method === 'app.mobile.snapshot.share') return parseMobileSnapshotReceipt(value, parseMobileSnapshotShare(params))
    if (method === 'app.mobile.snapshot.revoke') return parseMobileSnapshotWithdrawal(value, parseMobileSnapshotRevoke(params))
    if (method === 'app.mobile.snapshot.read') return parseMobileSnapshotResult(value, parseMobileSnapshotRead(params))
    if (method === 'app.mobile.report') return parseMobileWebReportReceipt(value, parseMobileWebReportParams(params)) as unknown as Record<string, unknown>
    if (method === 'capsule.input') return parseCapsuleInputResult(value, parseCapsuleInputRequest(params)) as unknown as Record<string, unknown>
    if (isCapsuleRuntimeMethod(method)) return parseCapsuleRuntimeResult(value) as unknown as Record<string, unknown>
    if (isCapsuleMethod(method)) return parseCapsuleRpcResult(method, value, parseCapsuleRpcParams(method, params)) as unknown as Record<string, unknown>
    if (method === 'app.search') return parseAgentMuxSearchPage(value, parseAgentMuxSearchInput(params)) as unknown as Record<string, unknown>
    if (method === 'goal.plan.discover') return parseGoalPlanDiscovery(value, params)
    if (method === 'goal.plan.peer') {
      const request = parseGoalPlanPeerRequest((params as import('./goal-plan-proof.js').GoalPlanPeerCall).request)
      return parseGoalDelegationRpcResult(request.method, value, request.params) as unknown as Record<string, unknown>
    }
    if (isGoalDelegationMethod(method)) return parseGoalDelegationRpcResult(method, value, parseGoalDelegationParams(method, params)) as unknown as Record<string, unknown>
    if (isObjectAvatarMethod(method)) return parseObjectAvatarResult(method, value, parseObjectAvatarParams(method, params)) as unknown as Record<string, unknown>
    if (isMoteAvatarWriteMethod(method)) return parseMoteAvatarWriteResult(method, value, parseMoteAvatarWriteParams(method, params)) as unknown as Record<string, unknown>
    if (isMoteAvatarSeriesMethod(method)) return parseMoteAvatarSeriesResult(method, value, parseMoteAvatarSeriesParams(method, params)) as unknown as Record<string, unknown>
    if (isCaptureSequenceMethod(method)) return parseCaptureSequenceResult(value, parseCaptureSequenceParams(method, params)) as unknown as Record<string, unknown>
    if (method === 'app.scroll') return parseAppScrollResult(value, parseAppScrollRequest(params))
    if (isAppPermissionMethod(method)) return parseAppPermissionResult(method, value, parseAppPermissionParams(method, params)) as unknown as Record<string, unknown>
    if (isAppCaptureMethod(method)) return parseAppCaptureResult(method, value, parseAppCaptureParams(method, params)) as unknown as Record<string, unknown>
    if (isAppWindowMethod(method)) return parseAppWindowPage(method, value, parseAppWindowParams(method, params)) as unknown as Record<string, unknown>
    if (isGitMethod(method)) return parseGitResult(method, value, parseGitParams(method, params)) as unknown as Record<string, unknown>
    if (method === 'file.share.undo') return parseFileShareUndoResult(value, parseFileShareUndoParams(params)) as unknown as Record<string, unknown>
    if (method === 'file.share.inspect') return parseFileShareInspectResult(value, parseFileShareInspectParams(params)) as unknown as Record<string, unknown>
    if (method === 'file.share') return parseFileShareResult(value, parseFileShareParams(params)) as unknown as Record<string, unknown>
    if (method === 'file.import') return parseFileImportResult(value, parseFileImportParams(params)) as unknown as Record<string, unknown>
    if (method === 'file.delete.snapshots') return parseFileDeleteSnapshotsResult(value, parseFileDeleteSnapshotsParams(params)) as unknown as Record<string, unknown>
    if (method === 'file.delete') return parseFileDeleteResult(value, parseFileDeleteParams(params)) as unknown as Record<string, unknown>
    if (method === 'file.move') return parseFileMoveResult(value, parseFileMoveParams(params)) as unknown as Record<string, unknown>
    if (method === 'file.mutation.watch') return parseFileMutationWatchOpening(value, parseFileMutationWatchParams(params)) as unknown as Record<string, unknown>
    if (method === 'file.stat') return parseFileStatResult(value, parseFileStatParams(params)) as unknown as Record<string, unknown>
    if (method === 'file.mkdir') return parseFileMkdirResult(value, parseFileMkdirParams(params)) as unknown as Record<string, unknown>
    if (method === 'file.mutation.inspect') return parseFileMutationInspectResult(value, parseFileMutationInspectParams(params)) as unknown as Record<string, unknown>
    if (isFileMethod(method)) return (method === 'file.upload' || method === 'file.upload.inspect' ? parseFileUploadResult(value, method === 'file.upload' ? parseFileUploadParams(params) : parseFileUploadIdentity(params)) : method === 'file.history' ? parseFileHistoryResult(value, parseFileHistoryParams(params)) : method === 'file.restore' ? parseFileRestoreResult(value, parseFileRestoreParams(params)) : method === 'file.undo' ? parseFileUndoResult(value, parseFileUndoParams(params)) : method === 'file.create' ? parseFileCreateResult(value, parseFileCreateParams(params)) : method === 'file.write' ? parseFileWriteResult(value, parseFileWriteParams(params)) : method === 'file.list' ? parseFileListResult(value, parseFileListParams(params)) : parseFileReadResult(value, parseFileReadParams(params))) as unknown as Record<string, unknown>
    if (isAgentLearningMethod(method)) return parseAgentLearningResult(method, value, parseAgentLearningParams(method, params)) as unknown as Record<string, unknown>
    if (isAutomationMethod(method)) return parseAutomationResult(method, value, parseAutomationParams(method, params)) as unknown as Record<string, unknown>
    if (isAutomationHookMethod(method)) return parseAutomationHookResult(method, value, parseAutomationHookParams(method, params)) as unknown as Record<string, unknown>
    if (method === 'context.access') return parseContextAccessResult(value, parseContextAccessQuery(params))
    if (isUserContextMethod(method)) return parseUserContextResult(method, value, parseUserContextParams(method, params)) as unknown as Record<string, unknown>
    if (isMoteChatMethod(method)) return parseMoteChatResult(method, value, parseMoteChatParams(method, params)) as unknown as Record<string, unknown>
    if (isMoteDialogueMethod(method)) return parseMoteDialogueResult(method,value,parseMoteDialogueParams(method,params)) as unknown as Record<string,unknown>
    if (isMoteConnectionMethod(method)) return parseMoteConnectionResult(method,value,parseMoteConnectionParams(method,params)) as unknown as Record<string,unknown>
    if (isConnectionMethod(method)) return parseConnectionResult(method, value, parseConnectionParams(method, params)) as unknown as Record<string, unknown>
    if (isApplicationAccessMethod(method)) return parseApplicationAccessResult(method,value,parseApplicationAccessParams(method,params)) as unknown as Record<string,unknown>
    if (method === 'node.locate') return parseNodeLocateResult(value, parseNodeLocateParams(params)) as unknown as Record<string, unknown>
    if (method === 'mesh.diagnose') {
      const { report } = rpcRecord(value, ['report'])
      if (typeof report !== 'string' || JSON.parse(report)?.schema !== 'agentmux.mesh-local-diagnostics.v1') throw new Error('Invalid Desktop Mesh diagnostics report.')
      return { report }
    }
    if (isMeshNetworkMethod(method)) return parseMeshNetworkResult(method, value, parseMeshNetworkParams(method, params)) as unknown as Record<string, unknown>
    if (isNodePublishingMethod(method)) return parseNodePublishingResult(method, value, parseNodePublishingParams(method, params)) as unknown as Record<string, unknown>
    if (method === 'settings.hosts.tailcat.inspect' || method === 'settings.hosts.tailcat.configure') return parseTailcatConfigurationResult(method, value, parseTailcatConfigurationParams(method, params)) as unknown as Record<string, unknown>
    if (isStorageRecoveryMethod(method)) return parseStorageRecoveryResult(method, value, parseStorageRecoveryParams(method, params)) as unknown as Record<string, unknown>
    if (method === 'notebook.storage.inspect' || method === 'notebook.storage.change') return parseNotesStorageInspection(value, parseNotesStorageParams(method, params).operationId) as unknown as Record<string, unknown>
    if (method === 'agent.provider.probe') return parseProviderProbeObservation(value, parseProviderProbeQuery(params)) as unknown as Record<string, unknown>
    if (method === 'agent.provider.ls') return parseProviderCatalogObservation(value, parseProviderCatalogQuery(params)) as unknown as Record<string, unknown>
    if (isHostSettingsMethod(method)) return parseHostSettingsResult(method, value, parseHostSettingsParams(method, params)) as unknown as Record<string, unknown>
    if (method === 'agent.open.describe') return parseAgentOpenDescription(value, parseAgentOpenDescribe(params)) as unknown as Record<string, unknown>
    if (method === 'space.folder.inspect') return parseFolderDirectoryInspection(value, parseFolderDirectoryInspectInput(params)) as unknown as Record<string, unknown>
    if (method === 'space.folder.register') return parseFolderSpaceReceipt(value, parseFolderSpaceRegisterInput(params)) as unknown as Record<string, unknown>
    if (Object.hasOwn(SPACE_LINK_METHODS,method)) return parseSpaceLinkResult(method as SpaceLinkMethod, value, parseSpaceLinkParams(method as SpaceLinkMethod, params)) as unknown as Record<string, unknown>
    if (isSpaceAuthorityMethod(method)) {
      const input = parseSpaceAuthorityParams(method, params)
      if (method === 'space.apply') {
        const p = record(value, ['reference','source','revision','diskDurability'])
        if (p.diskDurability !== 'confirmed') fail()
        parseSpaceSnapshot({reference:p.reference,source:p.source,revision:p.revision,scope:{space:null,zones:[],tabs:[],regions:[],bindings:[]}},input.reference)
      } else fail()
      return value as Record<string, unknown>
    }
    if (isTailcatKeyMethod(method)) return parseTailcatKeyResult(value, parseTailcatKeyParams(params)) as unknown as Record<string, unknown>
    if (isHostMaintenanceMethod(method)) return parseHostMaintenanceResult(method, value, parseHostMaintenanceParams(method, params)) as unknown as Record<string, unknown>
    if (isAgentProgressMethod(method)) return parseAgentProgressResult(method, value, parseAgentProgressParams(method, params)) as unknown as Record<string, unknown>
    if (isScheduleMethod(method)) return validateScheduleRpcResult(method, value, parseScheduleRpcParams(method, params)) as unknown as Record<string, unknown>
    if (isImageMethod(method)) return parseImageResult(method, value, parseImageParams(method, params)) as unknown as Record<string, unknown>
    if (isNativeDesktopMethod(method)) return parseNativeDesktopResult(method, value, parseNativeDesktopParams(method, params)) as unknown as Record<string, unknown>
    if (isAgentPromotionMethod(method)) return parseAgentPromotionResult(method, value, parseAgentPromotionParams(method, params)) as unknown as Record<string, unknown>
    if (isTopicMethod(method)) return parseTopicResult(method, value, parseTopicParams(method, params)) as unknown as Record<string, unknown>
    if (isAgentMuxRpcDeviceMethod(method)) return parseAgentMuxRpcDeviceResult(method, value,
      parseAgentMuxRpcDeviceParams(method, params)) as unknown as Record<string, unknown>
    if (Object.hasOwn(SPACE_CLOSE_METHODS, method)) { const selected = method as SpaceCloseMethod; return parseSpaceCloseResult(selected, value, parseSpaceCloseParams(selected, params)) as unknown as Record<string, unknown> }
    if (method === 'terminal.operation.inspect') return parseTerminalControlInspection(value, parseTerminalControlInspect(params)) as unknown as Record<string, unknown>
    if (method === 'terminal.input' || method === 'terminal.interrupt' || method === 'terminal.stop') return parseTerminalControlResult(value, parseTerminalControl(params, method === 'terminal.input' ? 'terminal-input' : method === 'terminal.interrupt' ? 'terminal-interrupt' : 'terminal-stop')) as unknown as Record<string, unknown>
    if (method === 'agent.information.inspect') return parseAgentInformationInspection(value, parseAgentInformationInspect(params)) as unknown as Record<string, unknown>
    if (method === 'agent.configuration.inspect') return parseAgentConfigurationInspection(value, parseAgentConfigurationInspect(params)) as unknown as Record<string, unknown>
    if (method === 'agent.configuration.set') return parseAgentConfigurationReceipt(value, parseAgentConfigurationSet(params)) as unknown as Record<string, unknown>
    if (method === 'agent.posture.inspect') return parsePostureInspection(value, parsePostureInspect(params)) as unknown as Record<string, unknown>
    if (method === 'agent.posture.set') return parsePostureSetResult(value, parsePostureSet(params)) as unknown as Record<string, unknown>
    const p = record(value), input = record(params)
    if (['schemaVersion', 'requestId', 'operation'].some(key => Object.hasOwn(p, key))) fail()
    switch (method) {
      case 'browser.input.inspect': return parseAgentInputContextCaptureRead(value, parseAgentInputContextCaptureReference(input)) as unknown as Record<string, unknown>
      case 'system.diagnostics.inspect': return parseDiagnosticEvidenceResult(value, input) as unknown as Record<string, unknown>
      case 'message.delivery.inspect': return parseDeliveryAttemptLookup(value, input.logId as string) as unknown as Record<string, unknown>
      case 'message.delivery.report': return parseDeliveryAttemptLookup(value, (input.record as import('./delivery-attempt.js').DeliveryAttempt).logId) as unknown as Record<string, unknown>
      case 'skill.ls':
      case 'skill.preview': {
        string(p.hostId); string(p.providerId)
        if (p.hostId !== input.hostId) fail()
        if (method === 'skill.ls') {
          record(p, ['hostId', 'sourceHostId', 'agentSessionId', 'providerId', 'workspacePath', 'skills'])
          string(p.sourceHostId); string(p.agentSessionId); string(p.workspacePath)
          if (p.agentSessionId !== input.agentSessionId) fail()
        } else {
          record(p, ['hostId', 'executorId', 'workspacePath', 'runtimeId', 'providerId', 'executorRevision', 'skills'])
          string(p.executorId); string(p.runtimeId); string(p.executorRevision)
          if (p.executorId !== input.executorId || p.workspacePath !== input.workspacePath ||
              input.expectedRuntimeId !== undefined && p.runtimeId !== input.expectedRuntimeId ||
              input.executorRevision !== undefined && p.executorRevision !== input.executorRevision) fail()
        }
        array(p.skills, value => {
          const skill = record(value, ['name', 'description', 'path', 'source', 'version'])
          string(skill.name); text(skill.description); string(skill.path); member(skill.source, ['project', 'user'])
          if (skill.version !== undefined) text(skill.version)
        })
        break
      }
      case 'agent.native.ls': {
        record(p, ['hostId', 'executorId', 'providerId', 'executorSource', 'capabilities', 'availability', 'sessions', 'issues'])
        string(p.hostId); string(p.executorId); string(p.providerId)
        if (p.executorSource !== undefined) {
          const source = record(p.executorSource, ['runtimeId', 'configRevision'])
          if (source.runtimeId !== undefined) string(source.runtimeId)
          if (typeof source.configRevision !== 'string' || !/^[a-f0-9]{64}$/u.test(source.configRevision)) fail()
        }
        parseAgentCapabilities(p.capabilities)
        if (p.hostId !== input.hostId || p.executorId !== input.executorId) fail()
        member(p.availability, ['available', 'unsupported'])
        array(p.sessions, value => {
          const candidate = record(value, ['source', 'title', 'createdAt', 'updatedAt', 'managed'])
          const source = parseAgentNativeResumeSource(candidate.source)
          if (source.nativeHandle.providerId !== p.providerId) fail()
          if (candidate.title !== undefined) text(candidate.title)
          if (candidate.createdAt !== undefined) timestamp(candidate.createdAt)
          timestamp(candidate.updatedAt)
          if (candidate.managed !== undefined) {
            const managed = record(candidate.managed, ['agentSessionId', 'executorId', 'run', 'state', 'retiredAt'])
            string(managed.agentSessionId); string(managed.executorId); runRef(managed.run)
            member(managed.state, ['active', 'retired'])
            if (managed.retiredAt !== undefined) count(managed.retiredAt)
            if (managed.state === 'retired' && managed.retiredAt === undefined) fail()
          }
        })
        if (p.availability === 'unsupported' && (p.sessions as unknown[]).length) fail()
        array(p.issues, value => { const issue = record(value, ['code', 'message']); string(issue.code); text(issue.message) })
        break
      }
      case 'agent.native.history': return parseNativeHistoryResult(value, parseNativeHistoryParams(params)) as unknown as Record<string, unknown>
      case 'agent.native.history.resource': return parseNativeHistoryResourceResult(value, parseNativeHistoryResourceParams(params)) as unknown as Record<string, unknown>
      case 'agent.native.confirm': {
        record(p, ['session', 'confirmation', 'persisted', 'current'])
        const request = parseAgentNativeSessionConfirmation(input), session = parseRpcAgentSession(p.session)
        const confirmation = record(p.confirmation, ['operationId', 'run', 'previousNativeHandle', 'nativeHandle', 'observedAt', 'candidateObservedAt', 'basis', 'previousInteraction', 'previousPromptSubmissionId'])
        if (p.persisted !== true || session.agentSessionId !== request.agentSessionId || session.run.runId !== request.expectedRun.runId ||
          confirmation.operationId !== request.operationId || runRef(confirmation.run).runId !== request.expectedRun.runId ||
          confirmation.candidateObservedAt !== request.expectedObservationAt || !isDeepStrictEqual(confirmation.previousNativeHandle, request.expectedNativeHandle) ||
          !isDeepStrictEqual(confirmation.nativeHandle, request.candidateNativeHandle)) fail()
        bool(p.current)
        if (confirmation.basis !== undefined) member(confirmation.basis, ['current-main', 'run-main-candidate'])
        const current = isDeepStrictEqual(session.nativeConfirmation, confirmation) && isDeepStrictEqual(session.nativeHandle, request.candidateNativeHandle)
        if (p.current !== current || ![session.nativeConfirmation, ...(session.nativeConfirmationHistory ?? [])].some(value => isDeepStrictEqual(value, confirmation))) fail()
        count(confirmation.observedAt)
        break
      }
      case 'agent.context': {
        let nativePage = p.native
        const expected = parseAgentContextParams(input)
        record(p, ['hostId', 'sourceHostId', 'agentSessionId', 'descriptor', 'session', 'status', 'runtimeDiagnostics', 'captured', 'native', 'unavailable', 'nextCursor'])
        if (p.hostId !== expected.hostId || p.agentSessionId !== expected.agentSessionId) fail()
        string(p.sourceHostId)
        const descriptor = record(p.descriptor, ['hostId', 'agentSessionId', 'state', 'retiredAt', 'pendingReopen', 'history'])
        if (descriptor.hostId !== p.sourceHostId || descriptor.agentSessionId !== expected.agentSessionId) fail()
        member(descriptor.state, ['active', 'retired'])
        if (descriptor.state === 'retired') count(descriptor.retiredAt)
        else if (descriptor.retiredAt !== undefined) fail()
        if (descriptor.pendingReopen !== undefined) { const pending = record(descriptor.pendingReopen, ['operationId']); if (pending.operationId !== undefined) string(pending.operationId) }
        if (descriptor.history !== undefined && !isDeepStrictEqual(
          normalizeSessionHistoryMetadata(descriptor.history), descriptor.history)) fail()
        const contextSession = (value: unknown) => {
          const session = parseRpcAgentSession(value)
          if (session.hostId !== p.sourceHostId || session.agentSessionId !== expected.agentSessionId || descriptor.state !== 'active') fail()
          if (descriptor.history !== undefined) {
            const h = record(descriptor.history)
            for (const key of ['providerId', 'executorId', 'workspacePath', 'createdAt'] as const) if (h[key] !== session[key]) fail()
            // Absence in an earlier diagnostic is unknown; a present binding
            // must describe the same exact source rather than another fork.
            if (session.nativeHandle !== undefined && !isDeepStrictEqual(session.nativeHandle, h.nativeHandle)) fail()
          }
          return session
        }
        if (p.session !== null) contextSession(p.session)
        if (p.status !== null) {
          contextSession(record(p.status).session)
          status(p.status, p.session === null ? undefined : contextSession(p.session))
        }
        if (p.captured !== null) {
          const timeline = record(p.captured, ['agentSessionId', 'revision', 'items'])
          if (timeline.agentSessionId !== expected.agentSessionId) fail(); count(timeline.revision)
          array(timeline.items, value => {
            const item = record(value) // The original normalizer below is the sole exhaustive captured-item contract.
            if (item.agentSessionId !== expected.agentSessionId) fail()
            const mutation = normalizeAgentTimelineMutation({ type: 'append', agentSessionId: expected.agentSessionId, item })
            if (mutation.type !== 'append' || !isDeepStrictEqual(mutation.item, item)) fail()
          })
        }
        if (p.native !== null) {
          const page = record(p.native, ['agentSessionId', 'sourceHostId', 'source', 'items', 'nextCursor', 'changesCursor', 'replayCursor', 'sourceSizeBytes'])
          if (page.agentSessionId !== expected.agentSessionId) fail()
          if (page.sourceHostId !== undefined && page.sourceHostId !== p.sourceHostId) fail()
          const source = record(page.source, ['providerId', 'nativeSessionId']); string(source.providerId); string(source.nativeSessionId)
          if (descriptor.history !== undefined && record(descriptor.history).providerId !== source.providerId) fail()
          const handle = descriptor.history === undefined ? undefined : record(descriptor.history).nativeHandle
          if (handle !== undefined && record(handle).kind === 'provider' && (record(handle).sessionId !== source.nativeSessionId || record(handle).providerId !== source.providerId)) fail()
          const normalized = normalizeSessionHistoryPage(source as { providerId: string; nativeSessionId: string }, page, expected.limit ?? 30)
          const { agentSessionId: _sid, sourceHostId, ...body } = page
          if (!isDeepStrictEqual(sessionHistoryWithoutMetrics(normalized), sessionHistoryWithoutMetrics({ ...body, items: body.items as unknown[] }))) fail()
          nativePage = { agentSessionId: page.agentSessionId, ...(sourceHostId === undefined ? {} : { sourceHostId }), ...normalized }
          if (page.sourceSizeBytes !== undefined) count(page.sourceSizeBytes)
        }
        array(p.unavailable, value => { const issue = record(value, ['source', 'code', 'message', 'recovery']); member(issue.source, ['captured', 'native', 'session', 'status', 'runtime']); string(issue.code); text(issue.message); text(issue.recovery) })
        string(p.nextCursor, true)
        if (p.runtimeDiagnostics !== null) parseRuntimeDiagnostics(p.runtimeDiagnostics)
        return { ...p, native: nativePage }
      }
      case 'runtime.profile.capture': return parseRuntimeV8ProfileResult(value, parseRuntimeV8ProfileInput(input))
      case 'system.metrics.host-profile.capture': return parseRuntimeV8ProfileResult(value, parseRuntimeV8ProfileInput(input, true))
      case 'runtime.network.inspect': return parseRuntimeNetworkSnapshot(value, input.fence as import('./hosted-client-contract.js').AgentMuxRuntimeFence)
      case 'runtime.bootstrap': parseRpcHostedBootstrap(p, input); break
      case 'runtime.invoke': record(p, ['value']); if (!Object.hasOwn(p, 'value')) fail(); break
      case 'runtime.release-consumer': record(p, ['released']); bool(p.released); break
      case 'agent.interaction.respond': case 'agent.interaction.inspect': {
        const raw = method === 'agent.interaction.inspect' ? record(p, ['receipt']).receipt : p
        if (raw === null && method === 'agent.interaction.inspect') break
        const receipt = normalizeInteractionOperationReceipt(raw)
        if (!isDeepStrictEqual(raw, receipt) || !rpcSessionTargetMatches(input.agentSessionId, receipt.agentSessionId) || receipt.operationId !== input.operationId) fail()
        if (method === 'agent.interaction.respond' && (!isDeepStrictEqual(receipt.run, input.expectedRun) || !isDeepStrictEqual(receipt.response, input.response) || !isDeepStrictEqual(receipt.externalAction, input.externalAction) ||
          !isDeepStrictEqual(agentInteractionRequestTarget(receipt.expectedRequest), agentInteractionRequestTarget(normalizeAgentInteractionRequest(input.expectedRequest))))) fail()
        if (method === 'agent.interaction.respond' && input.goalApproval !== undefined) {
          const selection = parseGoalApprovalSelection(input.goalApproval)
          if (receipt.goalApproval?.goalId !== selection.goalId || receipt.goalApproval.dispatchOperationId !== selection.dispatchOperationId) fail()
        }
        break
      }
      case 'agent.question.reply': {
        record(p, ['agentSessionId', 'source', 'recordId', 'questionIds', 'operationId', 'outcome', 'moteObservationId'])
        if (p.moteObservationId !== undefined) string(p.moteObservationId)
        const source = record(p.source, ['providerId', 'nativeSessionId']), expected = record(input.source)
        string(source.providerId); string(source.nativeSessionId)
        if (!rpcSessionTargetMatches(input.agentSessionId, String(p.agentSessionId)) || p.recordId !== input.recordId ||
          p.operationId !== input.operationId || p.outcome !== 'submitted' || source.providerId !== expected.providerId ||
          source.nativeSessionId !== expected.nativeSessionId) fail()
        array(p.questionIds, id => string(id))
        const answers = input.answers as Array<{ questionId: string }>
        if (!Array.isArray(answers) || JSON.stringify(p.questionIds) !== JSON.stringify(answers.map(answer => answer.questionId))) fail()
        break
      }
      case 'agent.history.resource': return parseSessionHistoryResourceResult(value, input as AgentSessionHistoryResourceParams)
      case 'agent.conversation.record': return parseExternalConversationReceipt(value, input as import('./external-conversation.js').AgentExternalConversationReference)
      case 'agent.conversation.snapshot.ls':
      case 'agent.conversation.snapshot.release': return parseConversationSnapshotResult(value, input as ConversationSnapshotInput | ConversationSnapshotReleaseInput)
      case 'agent.conversation.release': return parseConversationViewReleaseResult(value, input as import('./conversation.js').ConversationRef)
      case 'agent.conversation.checkpoint': return parseConversationCheckpointPage(value, input as import('./conversation.js').ConversationRef)
      case 'agent.conversation.changes': return parseConversationChangesPage(value, input as import('./conversation-changes.js').ConversationChangesInput)
      case 'agent.conversation.watch': return parseConversationWatchOpening(value, input as import('./conversation.js').ConversationRef)
      case 'agent.conversation.landmark.ls': return parseConversationLandmarkPage(value, parseConversationLandmarkQuery(input))
      case 'agent.conversation.landmark.apply': return parseConversationLandmarkWritePage(value, parseConversationLandmarkWrite(input))
      case 'agent.conversation.inspect': return parseConversationReadPage(value, input as import('./conversation-changes.js').ConversationTimelineReadInput)
      case 'agent.history.usage': return parseAgentSessionUsagePage(value, input as AgentSessionUsageInput)
      case 'agent.history.record.tier': return parseAgentSessionTierResult(value, input as AgentSessionTierInput)
      case 'agent.history.record.inspect': return parseAgentSessionRecordInspection(value, input as AgentSessionRecordInput)
      case 'agent.history.record.delete': return parseAgentSessionRecordReceipt(value, input as AgentSessionRecordDeleteInput)
      case 'agent.history': return parseAgentSessionHistoryReadPage(value, input as AgentSessionHistoryReadInput)
      case 'agent.continuity.control': {
        const result = parseAgentContinuityControlResult(value, parseAgentContinuityControlInput(input))
        if (result.state === 'active') parseRpcAgentSession(result.session)
        return result as unknown as Record<string, unknown>
      }
      case 'terminal.creation.retire': return parseTerminalCreationInspection(value,parseTerminalCreationRetire(input)) as unknown as Record<string,unknown>
      case 'terminal.creation.inspect': return parseTerminalCreationInspection(value, parseTerminalCreationInspect(input)) as unknown as Record<string, unknown>
      case 'terminal.ls': return parseTerminalListResult(value, parseTerminalListParams(input)) as unknown as Record<string, unknown>
      case 'terminal.inspect': return parseTerminalInspection(value, parseTerminalTarget(input.target)) as unknown as Record<string, unknown>
      case 'terminal.output': fail() // Ordered subscription only.
      case 'terminal.recover': {
        const { hostId: _host, ...request } = input
        return parseTerminalRecoveryResult(value, parseTerminalRecoveryInput(request)) as unknown as Record<string, unknown>
      }
      case 'agent.restart': {
        record(p, ['session'])
        const session = parseRpcAgentSession(p.session), expected = record(input.expectedRun)
        const operation = session.continuityOperations?.[String(input.operationId)]
        if (session.agentSessionId !== input.agentSessionId || !operation || operation.action !== 'restart' ||
          operation.previousRun.runId !== expected.runId || operation.kind !== 'resumed' || operation.newRun?.runId !== session.run.runId || session.run.runId === expected.runId) fail()
        break
      }
      case 'agent.restart.inspect': {
        record(p, ['agentSessionId', 'operationId', 'expectedRun', 'previousRun', 'phase', 'canRetry', 'session', 'newRun', 'observedAt', 'detail', 'failure'])
        if (p.agentSessionId !== input.agentSessionId || p.operationId !== input.operationId ||
          record(p.expectedRun).runId !== record(input.expectedRun).runId || record(p.previousRun).runId !== record(input.expectedRun).runId ||
          !['not-found', 'stopping', 'starting', 'restarted', 'failed', 'unconfirmed'].includes(String(p.phase)) || typeof p.canRetry !== 'boolean') fail()
        count(p.observedAt)
        if (p.detail !== undefined) text(p.detail)
        if (p.session !== undefined && parseRpcAgentSession(p.session).agentSessionId !== input.agentSessionId) fail()
        if (p.newRun !== undefined) { if (typeof record(p.newRun).runId !== 'string' || record(p.newRun).runId === record(input.expectedRun).runId) fail() }
        if (p.phase === 'restarted' && (!p.newRun || p.canRetry !== false)) fail()
        if (p.failure !== undefined) { const failure = record(p.failure, ['code', 'message', 'observedAt']); string(failure.code); text(failure.message); count(failure.observedAt); if (p.phase !== 'failed') fail() }
        if (p.phase === 'failed' && (!p.newRun || !p.failure || p.canRetry !== false)) fail()
        break
      }
      case 'agent.stop.inspect': {
        parseAgentStopInspection(p, input as AgentMuxAgentStopIdentity)
        break
      }
      case 'agent.refresh': {
        record(p, ['session'])
        const session = parseRpcAgentSession(p.session)
        if (session.agentSessionId !== input.agentSessionId) fail()
        break
      }
      case 'agent.inspect': case 'whoami': {
        record(p, method === 'whoami' ? ['session', 'status', 'view', 'unavailable'] : ['routeHostId', 'session', 'status', 'displayName', 'unavailable', 'parent'])
        const session = parseRpcAgentSession(p.session), target = method === 'whoami' ? { kind: 'self' } : record(input.target)
        if (p.parent !== undefined && !isDeepStrictEqual(p.parent, agentCreationParent(session))) fail()
        if (target.kind === 'agent-session' && (target.hostId === undefined
          ? !rpcSessionTargetMatches(target.agentSessionId, session.agentSessionId)
          : target.hostId !== p.routeHostId || target.agentSessionId !== session.agentSessionId) ||
          target.kind === 'self' && !rpcSessionTargetMatches('self', session.agentSessionId, credentials) ||
          target.kind === 'run' && runRef(target.run).runId !== session.run.runId) fail()
        if (target.kind === 'provider-native' || target.kind === 'acp-native') {
          const handle = session.nativeHandle
          if (!handle || handle.kind !== (target.kind === 'provider-native' ? 'provider' : 'acp') || handle.sessionId !== target.sessionId ||
            ('providerId' in handle ? handle.providerId !== target.providerId : handle.adapterId !== target.adapterId)) fail()
        }
        if (p.status !== null) status(p.status, session); issues(p.unavailable)
        if (method === 'agent.inspect') { string(p.routeHostId); const name = record(p.displayName, ['override', 'source', 'nameRevision', 'availability']); if (name.override !== null) text(name.override); if (name.source !== null) member(name.source, ['manual', 'launch', 'derived', 'retained']); if (name.nameRevision !== null) count(name.nameRevision); member(name.availability, ['observed', 'unavailable']) }
        else { const view = record(p.view); bool(view.attached)
          if (view.attached) { record(view, ['attached', 'region']); const region = record(view.region); if (region.agentSessionId !== session.agentSessionId) fail()
            // Reuse the existing presentation codec, including geometry and terminal facts.
            const { parseAgentMuxControlReceipt } = controlCodec
            parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: 'rpc-whoami-view', operation: 'inspect.region', ok: true, result: { region } })
          } else { member(view.reason, ['no-desktop-view', 'view-unavailable']); if (view.reason === 'view-unavailable') { const error = record(view.error, ['code', 'message']); string(error.code); text(error.message) } }
        }
        break
      }
      case 'agent.reopen': case 'agent.reopen.check': {
        record(p, ['session'])
        const session = parseRpcAgentSession(p.session)
        if (session.agentSessionId !== input.agentSessionId || !session.reopenedFrom ||
          session.reopenedFrom.observedAt !== input.expectedRetiredAt ||
          session.run.runId === session.reopenedFrom.run.runId) fail()
        break
      }
      case 'agent.ls': {
        record(p, ['sessions', 'unavailableSessions', 'retired', 'errors', 'nextCursor'])
        const identities = new Set<string>()
        const identity = (route: unknown, sid: unknown) => {
          const key = JSON.stringify([route, sid])
          if (identities.has(key)) fail()
          identities.add(key)
          if (input.agentSessionId !== undefined && sid !== input.agentSessionId) fail()
        }
        const metadata = (session: ReturnType<typeof normalizeAgentSession>, lastActivity: unknown) => {
          if (input.executorId !== undefined && session.executorId !== input.executorId || input.providerId !== undefined && session.providerId !== input.providerId ||
              input.since !== undefined && session.updatedAt < Number(input.since) || input.activitySince !== undefined &&
              (!lastActivity || Number((lastActivity as { observedAt: number }).observedAt) < Number(input.activitySince))) fail()
        }
        array(p.sessions, item => {
          const entry = record(item); string(entry.routeHostId); status(item, undefined, true)
          const session = parseRpcAgentSession(entry.session), observation = record(entry.observation)
          identity(entry.routeHostId, session.agentSessionId); metadata(session, entry.lastActivity)
          for (const [filter, field] of [['status', 'process'], ['semantic', 'semantic'], ['readiness', 'readiness']] as const)
            if (input[filter] !== undefined && observation[field] !== input[filter]) fail()
        })
        array(p.unavailableSessions, item => {
          const entry = record(item, ['routeHostId', 'session', 'code', 'message', 'lastActivity'])
          const session = parseRpcAgentSession(entry.session)
          string(entry.routeHostId); string(entry.code); text(entry.message)
          if (!isDeepStrictEqual(entry.lastActivity, agentDiscoveryActivity(session))) fail()
          identity(entry.routeHostId, session.agentSessionId); metadata(session, entry.lastActivity)
        })
        array(p.retired, item => {
          const retired = record(item, ['agentSessionId', 'hostId', 'routeHostId', 'state', 'retiredAt', 'history', 'pendingReopen'])
          string(retired.agentSessionId); string(retired.hostId); string(retired.routeHostId)
          if (retired.state !== 'retired') fail()
          identity(retired.routeHostId, retired.agentSessionId)
          if (['status', 'semantic', 'readiness', 'since', 'activitySince'].some(key => input[key] !== undefined)) fail()
          count(retired.retiredAt)
          if (retired.pendingReopen !== undefined) {
            const pending = record(retired.pendingReopen, ['operationId'])
            if (pending.operationId !== undefined) string(pending.operationId)
          }
          if (retired.history !== undefined) {
            const history = record(retired.history)
            for (const key of ['providerId', 'executorId', 'workspacePath']) string(history[key])
            count(history.createdAt)
          }
          const history = retired.history as Record<string, unknown> | undefined
          if (input.executorId !== undefined && history?.executorId !== input.executorId || input.providerId !== undefined && history?.providerId !== input.providerId) fail()
        })
        array(p.errors, item => { const error = record(item, ['agentSessionId', 'hostId', 'code', 'message']); string(error.agentSessionId, true); string(error.hostId); string(error.code); text(error.message) })
        if (p.nextCursor !== null) string(p.nextCursor)
        if (identities.size > Number(input.limit ?? 100)) fail()
        break
      }
      case 'agent.role.ls': record(p, ['bindings']); array(p.bindings, item => role(item)); break
      case 'agent.role.register': case 'agent.role.resolve': { record(p, ['binding']); const binding = role(p.binding)
        if (binding.role !== input.role || input.workspacePath !== undefined && binding.workspacePath !== input.workspacePath ||
          method === 'agent.role.register' && credentials && binding.agentSessionId !== credentials.agentSessionId) fail(); break }
      case 'goal.input.epoch': return parseGoalInputEpoch(value, parseGoalInputEpochInput(params)) as unknown as Record<string, unknown>
      case 'goal.participation.confirm': {
        const original = parseGoalParticipationConfirm(input)
        record(p, ['goal','operationId','diskDurability'])
        parseRpcControlResult('goal.inspect', { goal: p.goal, goalContinuations: [] })
        if ((p.goal as Record<string, unknown>).id !== original.goalId || p.operationId !== original.operationId || p.diskDurability !== 'confirmed') fail()
        break
      }
      case 'agent.automation.pause': case 'agent.automation.inspect': { parseAgentAutomationInspection(p, parseAgentAutomationTarget(input)); break }
      case 'agent.input.submit': {
        const submitted = parseAgentInputSubmit(input), packet = submitted.capturedContext
        record(p, ['key', 'record', 'input','moteObservationId'])
        if(p.moteObservationId!==undefined)string(p.moteObservationId)
        const key = validateAgentPromptInputKey(p.key)
        if (key.kind !== 'prompt' || key.agentSessionId !== input.agentSessionId || key.submissionId !== input.operationId || !isDeepStrictEqual(key.expectedRun, input.expectedRun)) fail()
        if (key.kind !== 'prompt') return fail()
        const observed = p.input === undefined || p.input === null ? null : inputReceipt(p.input)
        if (observed && (!isDeepStrictEqual(observed.key, key) || !isDeepStrictEqual(observed.admission, p.record))) fail()
        if (p.record !== null) {
          const original = parsePromptSubmissionRecord(p.record), message = original.admission?.intent?.message ?? original.launch?.message
          const deliveryKey = observed ? agentInputDeliveryKey(observed.control) : key
          const expectedContext = packet ? message?.inputContext : submitted.inputContext
          const expectedNote = composeAgentPrompt(undefined, packet ? packet.agentMuxNote : agentInputGuidance(submitted, message)).systemContext
          if (packet) {
            if (!expectedContext) fail()
            const {schema:_schema,inputContext:_context,...proof} = createAgentInputContextCaptureRecord({reference:packet.reference,
              binding:{executionHostId:'local',agentSessionId:submitted.agentSessionId,originRun:submitted.expectedRun},prompt:submitted.prompt,
              ...(packet.agentMuxNote === undefined ? {} : {agentMuxNote:packet.agentMuxNote}),inputContext:expectedContext!})
            if (!isDeepStrictEqual(message?.inputContextCaptureProof,proof)) fail()
          } else if (message?.inputContextCaptureProof !== undefined) fail()
          if (original.agentSessionId !== key.agentSessionId || !isDeepStrictEqual(original.run, deliveryKey.expectedRun) ||
              (original.admission?.submissionId ?? original.launch?.input.submissionId) !== agentPromptInputId(deliveryKey) ||
              original.admission?.inputKey && !isDeepStrictEqual(original.admission.inputKey, deliveryKey) ||
              !message || message.focusTask !== undefined && !isDeepStrictEqual(message.focusTask, submitted.focusTask) ||
              message.userContent !== input.prompt || !isDeepStrictEqual(message.inputContext, expectedContext) ||
              !isDeepStrictEqual(message.inputImages?.map(({ observation: _observation, ...reference }) => reference), input.inputImages) ||
              (!isHumanPromptAdmission(submitted.admissionIntent?.kind) || packet || submitted.moteGuidance) &&
                message.authorHuman !== (submitted.moteGuidance === true || packet ? true : undefined) ||
              message.authorAgentSessionId !== undefined || message.authorExternal !== undefined ||
              submitted.sourceChannel !== undefined && message.sourceChannel !== submitted.sourceChannel ||
              message.systemContext !== expectedNote || message.inputContextSource !== (packet ? 'host-capture' : submitted.inputContext === undefined ? undefined : 'caller-declared')) fail()
        }
        break
      }
      case 'agent.input.changes': {
        record(p, ['hostId', 'agentSessionId', 'source', 'throughSequence', 'changes', 'nextCursor', 'checkpoint', 'coverage'])
        if (p.hostId !== input.hostId) fail()
        const { hostId: _route, ...page } = p
        const { hostId: _target, ...read } = input
        parseAgentInputChangesPage(page, read as import('./agent-input-changes.js').AgentInputChangesRead)
        break
      }
      case 'agent.input.epoch': {
        record(p, ['hostId','inputEpoch'])
        if(p.hostId!==input.hostId) fail()
        if(p.inputEpoch!==null) string(p.inputEpoch)
        break
      }
      case 'agent.input.ls': {
        record(p, ['hostId', 'agentSessionId', 'queueId', 'cut', 'budgetBytes', 'items', 'nextCursor', 'coverage'])
        if (p.hostId !== input.hostId) fail()
        const { hostId: _route, ...page } = p
        const { hostId: _target, ...read } = input
        parseAgentInputMailboxPage(page, read as import('./agent-input-mailbox.js').AgentInputMailboxRead)
        break
      }
      case 'agent.input.resource': return parseAgentInputResourceResult(value, parseAgentInputResourceRead(params)) as unknown as Record<string, unknown>
      case 'agent.input.observation': {
        record(p,['inspection'])
        if (p.inspection !== null) {
          const read = record(p.inspection,['observation','inputText','notices'])
          const original = parseMoteInputObservation(read.observation)
          if (original.id !== input.observationId || moteInputMember(original.origin) !== input.agentSessionId ||
              read.inputText !== null && typeof read.inputText !== 'string') fail()
          const notices = record(read.notices,['input','result'])
          for (const phase of ['input','result']) if (notices[phase] !== undefined) {
            const notice = record(notices[phase],['state','notificationId','key','reason','mode','preparedAt','resultRecordedAt'])
            if (notice.notificationId !== original.notices[phase as 'input'|'result']) fail()
            member(notice.state,['pending','submitted','unconfirmed','not-applied'])
            const key = validateAgentPromptInputKey(notice.key)
            if (key.kind !== 'prompt' || key.submissionId !== notice.notificationId || key.agentSessionId !== original.binding?.primary.agentSessionId) fail()
          }
        }
        break
      }
      case 'agent.input.inspect': {
        record(p, ['record', 'input','moteObservationId','sourceNow','activity'])
        if (p.activity !== undefined) {
          const activity = record(p.activity, ['key', 'state', 'source', 'sourceId', 'sourceNow', 'issue'])
          if (input.kind === 'message-control' || input.activity !== true ||
              !isDeepStrictEqual(validateAgentPromptInputKey(activity.key), validateAgentPromptInputKey(input.key)) ||
              !['idle', 'active', 'unconfirmed'].includes(String(activity.state)) ||
              !['native-hook', 'native-provider', 'interaction', 'unconfirmed'].includes(String(activity.source)) ||
              activity.sourceId !== null && typeof activity.sourceId !== 'string' ||
              activity.issue !== null && typeof activity.issue !== 'string') fail()
          count(activity.sourceNow)
        }
        if(p.sourceNow!==undefined)count(p.sourceNow)
        if(p.moteObservationId!==undefined)string(p.moteObservationId)
        const observed = p.input === null || p.input === undefined ? null : inputReceipt(p.input)
        if (input.kind === 'message-control') {
          if (observed && observed.originalControlOperationId !== input.originalControlOperationId || p.record !== null && !observed ||
              observed && !isDeepStrictEqual(p.record, observed.admission)) fail()
          break
        }
        const key = validateAgentPromptInputKey(input.key)
        if (observed && ((!isDeepStrictEqual(observed.key, key) && !isDeepStrictEqual(agentInputDeliveryKey(observed.control), key)) ||
            !isDeepStrictEqual(p.record, observed.admission))) fail()
        if (p.record !== null) {
          const original = parsePromptSubmissionRecord(p.record), deliveryKey = observed ? agentInputDeliveryKey(observed.control) : key
          if (original.agentSessionId !== key.agentSessionId || original.run.runId !== deliveryKey.expectedRun.runId ||
              (original.admission?.submissionId ?? original.terminalPromptSubmission?.submissionId ?? original.launch?.input.submissionId ?? original.admission?.operationId) !== agentPromptInputId(deliveryKey) ||
              original.admission?.inputKey && !isDeepStrictEqual(original.admission.inputKey, deliveryKey)) fail()
        }
        break
      }
      case 'agent.input.stop': {
        record(p, ['ref', 'cancelOperationId', 'outcome', 'at'])
        if (!isDeepStrictEqual(validateAgentInputWaitRef(p.ref), validateAgentInputWaitRef(input.ref)) || p.cancelOperationId !== input.cancelOperationId) fail()
        member(p.outcome, ['stopped-before-dispatch', 'observation-stopped', 'already-settled', 'stale-generation']); timestamp(p.at)
        break
      }
      case 'agent.input.rejoin': {
        const receipt = inputReceipt(p), original = validateAgentInputWaitRef(input.ref)
        if (!isDeepStrictEqual(receipt.key, original.key) || receipt.ref.waitGeneration < original.waitGeneration) fail()
        break
      }
      case 'message.federation.intake': case 'message.federation.approve': {
        const packet = method === 'message.federation.approve' ? parseMessageApprovalCandidate(input).packet : parseSignedMessage(input.packet)
        const envelope = message(p)
        if (!isDeepStrictEqual(envelope, packet.envelope) || !isDeepStrictEqual(p.provenance, packet.provenance)) fail()
        if (method === 'message.federation.approve' && (p.recipientInbox === undefined || p.deliveryMode !== 'reference')) fail()
        for (const key of ['queueId', 'receiptId', 'messageId']) string(p[key]); break
      }
      case 'message.federation.outbox': {
        const { packet } = parseMessageApprovalCandidate(p)
        if (packet.envelope.messageId !== input.messageId || packet.envelope.operationId !== input.operationId) fail()
        break
      }
      case 'message.federation.export': {
        const thread = parseFederatedThread(p)
        if (thread.source.envelope.messageId !== (input.authority as Record<string, unknown>).sourceMessageId) fail()
        break
      }
      case 'agent.send': {
        record(p, ['queueId', 'receiptId', 'messageId', 'sequence', 'envelope', 'delivery', 'deliveryMode', 'notification', 'promptCondition', 'agentSessionId', 'sourceChannel', 'sourceDevice', 'admissionIntent', 'inputReceipt', 'provenance', 'transport', 'peerInbox', 'recipientInbox'])
        if (p.sourceChannel !== undefined) normalizeMessageChannel(p.sourceChannel)
        if (p.sourceDevice !== undefined) normalizeOperationDevice(p.sourceDevice)
        const envelope = message(p)
        if(envelope.recipientInputEpoch!==input.recipientInputEpoch)fail()
        if (input.expectedRun !== undefined) {
          const intent = p.admissionIntent === undefined ? undefined : validateAgentPromptAdmissionIntent(p.admissionIntent)
          const capturedRun = envelope.recipientRunId ?? (p.promptCondition === undefined || p.promptCondition === null ? undefined :
            validateAgentPromptCondition(p.promptCondition).expectedRun.runId) ??
            (intent?.kind === 'exact-condition' ? intent.condition.expectedRun.runId : intent?.expectedRun.runId)
          if (capturedRun !== runRef(input.expectedRun).runId) fail()
        }
        if (p.inputReceipt !== undefined) {
          const receipt = inputReceipt(p.inputReceipt)
          if (receipt.key.kind !== 'message' || receipt.key.messageId !== envelope.messageId || receipt.originalControlOperationId !== envelope.operationId ||
              receipt.key.agentSessionId !== envelope.recipientSessionId || receipt.key.expectedRun.runId !== envelope.recipientRunId ||
              p.delivery && (p.delivery as { state?: string }).state === 'delivered' && receipt.status !== 'admitted' && receipt.status !== 'terminal-confirmed') fail()
        }
        if (p.admissionIntent !== undefined) {
          const intent = validateAgentPromptAdmissionIntent(p.admissionIntent)
          if (intent.kind === 'exact-condition' || input.execution !== 'immediate' || intent.expectedRun.runId !== envelope.recipientRunId) fail()
          if (input.admissionIntent !== undefined && !isDeepStrictEqual(input.admissionIntent, intent)) fail()
        }
        for (const key of ['queueId', 'receiptId', 'messageId']) string(p[key])
        if (p.messageId !== envelope.messageId || input.messageId === undefined && envelope.operationId !== input.operationId || envelope.body !== input.text ||
          input.messageId !== undefined && envelope.messageId !== input.messageId) fail()
        const target = record(input.target)
        if (target.kind === 'reply' && (envelope.replyTo !== target.sourceMessageId ||
          envelope.correlationId !== target.sourceMessageId || input.threadId !== undefined && envelope.threadId !== input.threadId)) fail()
        if (target.kind === 'agent-session' && !rpcSessionTargetMatches(target.agentSessionId, envelope.recipientSessionId ?? '') ||
          target.kind === 'self' && !rpcSessionTargetMatches('self', envelope.recipientSessionId ?? '', credentials) ||
          p.agentSessionId !== undefined && p.agentSessionId !== envelope.recipientSessionId ||
          credentials && envelope.senderSessionId !== credentials.agentSessionId) fail()
        break
      }
      case 'agent.broadcast': {
        const normalized = normalizeBroadcastInput(input as unknown as import('./agent-message-broadcast.js').AgentMuxMessageBroadcastInput)
        const receipt = parseBroadcastReceipt(p, normalized.operationId, credentials?.agentSessionId, normalized.text)
        if (!isDeepStrictEqual(receipt.targets.map(target => target.agentSessionId), normalized.recipientSessionIds)) fail()
        break
      }
      case 'agent.broadcast.inspect': {
        record(p, ['hostId', 'broadcast']); string(p.hostId)
        if (input.hostId !== undefined && p.hostId !== input.hostId) fail()
        if (p.broadcast !== null) parseBroadcastReceipt(p.broadcast, String(input.operationId), credentials?.agentSessionId)
        break
      }
      case 'agent.discuss': record(p, ['threadId', 'delivery', 'targetAgentSessionId', 'creation']); string(p.threadId); string(p.targetAgentSessionId); if (!isAgentDeliveryState(p.delivery)) fail();
        if (!isDeepStrictEqual(parseAgentCreationFact(p.creation), p.creation)) fail(); break
      case 'agent.takeover.deliver.ls': parseAgentTakeoverDeliveryPage(p, input as AgentTakeoverQuery); break
      case 'agent.takeover.ls': parseAgentTakeoverPage(p, input as AgentTakeoverQuery); break
      case 'agent.spawn.ls': {
        record(p, ['hostId', 'participantSessionId', 'direction', 'creatorRuntimeId', 'records', 'nextCursor', 'coverage'])
        if (p.hostId !== input.hostId || p.participantSessionId !== input.participantSessionId || p.direction !== input.direction ||
          credentials && p.participantSessionId !== credentials.agentSessionId ||
          input.creatorRuntimeId !== undefined && p.creatorRuntimeId !== input.creatorRuntimeId) fail()
        string(p.participantSessionId); member(p.direction, ['created', 'creator']); string(p.creatorRuntimeId, true)
        if (p.nextCursor !== null) string(p.nextCursor)
        const coverage = record(p.coverage, ['scope', 'history'])
        if (coverage.scope !== 'selected-owner' || coverage.history !== 'recorded-creations') fail()
        let previous = ''
        array(p.records, value => {
          const row = record(value, ['agentSessionId', 'phase', 'currentRun', 'createdAt', 'creation'])
          string(row.agentSessionId); const sid = row.agentSessionId as string
          if (Buffer.compare(Buffer.from(sid), Buffer.from(previous)) <= 0) fail(); previous = sid
          member(row.phase, ['prepared', 'active', 'retired', 'closed']); timestamp(row.createdAt)
          if (['prepared', 'closed'].includes(String(row.phase)) ? row.currentRun !== null : row.currentRun === null) fail()
          if (row.currentRun !== null) runRef(row.currentRun)
          const creation = parseAgentCreationFact(row.creation)
          const creator = creation.createdBy ?? fail()
          if (!isDeepStrictEqual(creation, row.creation) || ['prepared', 'closed'].includes(String(row.phase)) && creation.createdRun ||
            row.phase === 'closed' && (creation.resolution?.outcome !== 'fenced' || creation.resolution.agentSessionId !== sid || creation.resolution.createOperationId !== creation.createOperationId)) fail()
          if (p.direction === 'creator' ? sid !== p.participantSessionId : creator.agentSessionId !== p.participantSessionId ||
            (p.creatorRuntimeId === null ? creator.owner.kind !== 'local' : creator.owner.kind !== 'runtime' || creator.owner.runtimeId !== p.creatorRuntimeId)) fail()
        })
        if ((p.records as unknown[]).length > Number(input.limit ?? 50) || p.nextCursor !== null && !(p.records as unknown[]).length) fail()
        break
      }
      case 'agent.handoff': record(p, ['ownerAgentSessionId', 'originAwaits', 'taskId', 'at']); if (!rpcSessionTargetMatches(input.toAgentSessionId, String(p.ownerAgentSessionId)) || p.taskId !== input.taskId || p.originAwaits !== false) fail(); count(p.at); break
      case 'message.inbox.handled': case 'message.inbox.handled.inspect': {
        if (method === 'message.inbox.handled.inspect') {
          record(p, ['receipt'])
          if (p.receipt === null) break
        }
        const receipt = record(method === 'message.inbox.handled' ? p : p.receipt,
          ['consumerId', 'readerRun', 'operationId', 'incarnation', 'at', 'items'])
        string(receipt.consumerId); string(receipt.operationId); string(receipt.incarnation); count(receipt.at)
        const run = runRef(receipt.readerRun)
        if (credentials && receipt.consumerId !== credentials.agentSessionId || receipt.operationId !== input.operationId ||
            input.readerRun !== undefined && run.runId !== runRef(input.readerRun).runId) fail()
        const ids = new Set<unknown>()
        array(receipt.items, value => {
          const item = record(value, ['messageId', 'handledAt', 'alreadyHandled', 'reminder', 'notificationId'])
          string(item.messageId); count(item.handledAt); member(item.reminder, ['stopped', 'in-flight', 'submitted'])
          if (item.notificationId !== undefined || item.reminder !== 'stopped') string(item.notificationId)
          if (ids.has(item.messageId) || typeof item.alreadyHandled !== 'boolean' || !item.alreadyHandled && item.handledAt !== receipt.at) fail()
          ids.add(item.messageId)
        })
        if (!ids.size || ids.size > 100 || method === 'message.inbox.handled' &&
            (!Array.isArray(input.messageIds) || !isDeepStrictEqual(ids, new Set(input.messageIds)))) fail()
        break
      }
      case 'message.inbox.check': case 'message.inbox.ack': {
        record(p, method.endsWith('.check') ? ['consumerId', 'readerRun', 'generation', 'messages'] : ['consumerId', 'readerRun', 'nextGeneration', 'acknowledgedMessageIds'])
        string(p.consumerId); const run = runRef(p.readerRun)
        if (credentials && p.consumerId !== credentials.agentSessionId || input.readerRun !== undefined && run.runId !== runRef(input.readerRun).runId) fail()
        if (method.endsWith('.check')) { count(p.generation); array(p.messages, item => { const envelope = message(item); if (credentials && envelope.recipientSessionId !== credentials.agentSessionId) fail() }) }
        else { count(p.nextGeneration); array(p.acknowledgedMessageIds, item => string(item)) }
        break
      }
      case 'message.federation.dispatch-intake': case 'message.dispatch.report': {
        if (p.kind !== 'dispatch-event-submission') { if (method === 'message.federation.dispatch-intake') fail(); dispatch(p, input); break }
        record(p, ['kind', 'sourceMessageId', 'replyMessageId', 'event', 'diskDurability'])
        const event = parseSignedDispatchEvent(p.event)
        if (p.diskDurability !== 'confirmed' || p.sourceMessageId !== event.sourceMessageId || p.replyMessageId !== event.replyMessageId ||
          method === 'message.dispatch.report' && (p.sourceMessageId !== input.sourceMessageId || p.replyMessageId !== input.replyMessageId || event.kind !== input.kind || credentials && event.provenance.source.agentSessionId !== credentials.agentSessionId) ||
          method === 'message.federation.dispatch-intake' && !isDeepStrictEqual(p.event, input.event)) fail()
        break
      }
      case 'message.dispatch.open': case 'message.dispatch.inspect': dispatch(p, input); break
      case 'message.notify': case 'message.notify.inspect': {
        record(p, method === 'message.notify.inspect' ? ['hostId', 'notification', 'input', 'inputOrigin'] : ['hostId', 'notification', 'input'])
        if (method === 'message.notify.inspect' && p.inputOrigin !== null) parseAgentInputJournalCut(p.inputOrigin)
        if (p.hostId !== input.hostId) fail()
        if (method === 'message.notify.inspect' && p.notification === null) { if (p.input !== null || p.inputOrigin !== null) fail(); break }
        const raw = record(p.notification, ['notificationId', 'key', 'messageIds', 'wire', 'condition', 'mode', 'idle', 'turnEnd', 'state', 'reason', 'preparedAt', 'resultRecordedAt'])
        const notice = validateMessageNotification(raw as unknown as import('./agent-message-notification.js').AgentMuxMessageNotification)
        if (notice.notificationId !== input.operationId || method === 'message.notify' && (notice.mode !== 'steer' || !isDeepStrictEqual(notice.messageIds, input.messageIds))) fail()
        if (p.input !== null) {
          const receipt = parsePromptSubmissionRecord(p.input)
          if (!isMessageNotificationInput(notice, receipt)) fail()
        }
        break
      }
      case 'message.read': {
        record(p, ['hostId', 'message', 'field']); string(p.hostId)
        if (input.hostId !== undefined && p.hostId !== input.hostId) fail()
        validateMessageFieldRead(input as import('./agent-message-query.js').AgentMuxMessageReadRequest)
        if (input.field !== undefined) {
          if (p.message !== null || p.field === undefined) fail()
          if (p.field !== null) parseMessageFieldPage(p.field, input as import('./agent-message-query.js').AgentMuxMessageFieldRead, credentials?.agentSessionId)
          break
        }
        if (p.field !== undefined) fail()
        if (p.message !== null) {
          const original = record(p.message, ['sequence', 'envelope', 'delivery', 'deliveryMode', 'notification', 'promptCondition', 'execution', 'admissionIntent', 'sourceChannel', 'sourceDevice', 'inputOrigin', 'provenance', 'transport', 'peerInbox'])
          if (original.inputOrigin !== null) parseAgentInputJournalCut(original.inputOrigin)
          const envelope = message(original, input.notificationId as string | undefined)
          const participant = parseMessageParticipantSelection(input)
          if (participant && !messageHasParticipant(envelope, participant.participantSessionId, participant.participantRuntimeId)) fail()
          if ((input.messageId === undefined ? envelope.operationId !== input.operationId : envelope.messageId !== input.messageId) || credentials && envelope.senderSessionId !== credentials.agentSessionId &&
            envelope.recipientSessionId !== credentials.agentSessionId) fail()
          if (original.execution !== undefined) member(original.execution, ['default', 'immediate'])
          if (original.admissionIntent !== undefined) validateAgentPromptAdmissionIntent(original.admissionIntent)
          if (original.sourceChannel !== undefined) normalizeMessageChannel(original.sourceChannel)
          if (original.sourceDevice !== undefined) normalizeOperationDevice(original.sourceDevice)
        }
        break
      }
      case 'message.events': {
        const page = record(p, ['hostId', 'participantSessionId', 'afterSequence', 'latest', 'beforeSequence', 'throughSequence', 'incarnation', 'messageId', 'broadcastOperationId', 'events', 'nextAfterSequence', 'nextBeforeSequence'])
        string(page.hostId)
        if (input.hostId !== undefined && page.hostId !== input.hostId || credentials && page.participantSessionId !== credentials.agentSessionId) fail()
        const { hostId: _hostId, ...original } = page
        const { hostId: _requestHostId, ...query } = input
        parseMessageEventsPage(original, { ...query, participantSessionId: input.participantSessionId ?? credentials?.agentSessionId } as import('./agent-message-events.js').AgentMuxMessageEventsQuery)
        break
      }
      case 'message.ls': {
        record(p, ['hostId', 'participantSessionId', 'direction', 'replyTo', 'messages', 'nextBeforeSequence'])
        string(p.hostId); string(p.participantSessionId); member(p.direction, ['incoming', 'outgoing'])
        if (input.hostId !== undefined && p.hostId !== input.hostId || p.direction !== input.direction || p.replyTo !== input.replyTo ||
          p.replyTo !== undefined && (p.direction !== 'incoming' || typeof p.replyTo !== 'string' || !p.replyTo) ||
          p.participantSessionId !== (input.participantSessionId ?? credentials?.agentSessionId) ||
          credentials && p.participantSessionId !== credentials.agentSessionId) fail()
        const limit = input.limit ?? 50, before = input.beforeSequence ?? Number.MAX_SAFE_INTEGER
        let previous = before as number
        const seen = new Set<string>()
        array(p.messages, item => {
          const entry = record(item, ['sequence', 'envelope', 'delivery', 'deliveryMode', 'notification', 'bodyPreview', 'bodyBytes'])
          count(entry.sequence); count(entry.bodyBytes); text(entry.bodyPreview); delivery(entry.delivery)
          if (entry.sequence === 0 || (entry.sequence as number) >= previous || (entry.bodyPreview as string).length > 240) fail()
          previous = entry.sequence as number
          const metadata = record(entry.envelope, ['schema', 'messageId', 'operationId', 'createdAt', 'sender', 'recipient',
            'threadId', 'correlationId', 'replyTo', 'workspaceId', 'senderSessionId', 'senderRunId', 'recipientSessionId', 'recipientRunId', 'senderRuntimeId', 'recipientRuntimeId', 'recipientInputEpoch'])
          record(metadata.sender, ['kind', 'agentSessionId']); record(metadata.recipient, ['kind', 'agentSessionId'])
          const envelope = validateAgentMuxMessageEnvelope({ ...metadata, body: '' })
          notificationStatus(entry, envelope)
          if (envelope.sender.kind !== 'agent-session' || envelope.recipient.kind !== 'agent-session' ||
            envelope.sender.agentSessionId !== envelope.senderSessionId || envelope.recipient.agentSessionId !== envelope.recipientSessionId ||
            envelope[p.direction === 'incoming' ? 'recipientSessionId' : 'senderSessionId'] !== p.participantSessionId || seen.has(envelope.messageId) ||
            p.replyTo !== undefined && (envelope.replyTo !== p.replyTo || envelope.messageId === p.replyTo)) fail()
          const runtimeId = envelope[p.direction === 'incoming' ? 'recipientRuntimeId' : 'senderRuntimeId']
          if (input.participantRuntimeId !== undefined && runtimeId !== undefined && runtimeId !== input.participantRuntimeId) fail()
          seen.add(envelope.messageId)
        })
        if ((p.messages as unknown[]).length > (limit as number)) fail()
        count(p.nextBeforeSequence, true)
        if (p.nextBeforeSequence !== null && (p.nextBeforeSequence === 0 || p.nextBeforeSequence !== previous ||
          (p.messages as unknown[]).length !== limit)) fail()
        break
      }
      case 'message.dispatch.sync': dispatchObservation(p, { ...input, hostId: 'local' }); break
      case 'message.dispatch.read': dispatchObservation(p, input); break
      case 'message.dispatch.ls': dispatchPage(p, input); break
      case 'goal.activity.history': {
        const result = parseGoalActivityHistoryResult(p, parseGoalActivityHistoryParams(input))
        controlResult('demand.activity.read', { demandId: result.goalId, activities: result.activities, diskDurability: result.diskDurability })
        return result as unknown as Record<string, unknown>
      }
      case 'goal.activity': {
        record(p, ['activity', 'diskDurability', 'coverage']); activity(p.activity); member(p.diskDurability, ['confirmed'])
        const coverage = record(p.coverage, ['scope', 'observation', 'order', 'matchedGoalCount', 'totalActivityCount', 'returnedActivityCount', 'limit', 'truncated'])
        member(coverage.scope, ['matching-goals']); member(coverage.observation, ['selected-goals-then-confirmed-activity']); member(coverage.order, ['goal-order-then-append'])
        for (const key of ['matchedGoalCount', 'totalActivityCount', 'returnedActivityCount', 'limit']) count(coverage[key])
        if (coverage.returnedActivityCount !== (p.activity as unknown[]).length || Number(coverage.limit) < 1 || Number(coverage.limit) > 1000 ||
          Number(coverage.returnedActivityCount) > Number(coverage.limit) || Number(coverage.totalActivityCount) < Number(coverage.returnedActivityCount) ||
          coverage.truncated !== (Number(coverage.totalActivityCount) > Number(coverage.returnedActivityCount))) fail()
        break
      }
      case 'app.snapshot': {
        record(p, ['projects', 'workspaces', 'topics', 'motes', 'spaces', 'zones', 'executors', 'agents', 'sessions', 'goals', 'decisions', 'activity', 'unavailable'])
        controlResult('list.projects', { projects: p.projects }); controlResult('list.agents', { agents: p.executors }); controlResult('list.active-agents', { agents: p.agents })
        parseRpcControlResult('goal.ls', { goals: p.goals })
        parseRpcControlResult('space.ls', { catalog: { spaces: p.spaces, zones: p.zones, tabs: [], regions: [], bindings: [], locations: [] } })
        array(p.sessions, item => { string(record(item).routeHostId); status(item, undefined, true) }); activity(p.activity); issues(p.unavailable, true)
        array(p.decisions, item => { const d = record(item, ['goalId', 'decisions']); string(d.goalId); parseRpcControlResult('goal.decisions', d, { goalId: d.goalId }) })
        array(p.workspaces, item => { const w = record(item, ['workspaceId', 'hostId', 'name', 'projectId', 'path', 'kind', 'repoPath', 'branch'])
          for (const key of ['workspaceId', 'hostId', 'path', 'kind']) string(w[key]); text(w.name); for (const key of ['projectId', 'repoPath', 'branch']) string(w[key], true) })
        const topic = (item: unknown) => { const t = record(item, ['id', 'topicId', 'workspaceId', 'hostId', 'path', 'spaceId', 'kind', 'directoryPath', 'topicPath', 'title', 'summary', 'readError', 'soul', 'moteArchive', 'collaborators', 'wiki'])
          for (const key of ['id', 'topicId', 'workspaceId', 'hostId', 'path', 'directoryPath', 'topicPath']) string(t[key]); string(t.spaceId, true); text(t.title); text(t.summary); member(t.kind, ['topic', 'mote', 'unknown'])
          array(t.collaborators, item => { const c = record(item, ['fileName', 'providerId', 'sessionId']); for (const key of ['fileName', 'providerId', 'sessionId']) string(c[key]) })
          if (t.readError !== undefined) text(t.readError)
          if (t.soul !== undefined) { const s = record(t.soul, ['path', 'content', 'version']); string(s.path); text(s.content); string(s.version) }
          if (t.wiki !== undefined) { const w = record(t.wiki, ['path', 'content', 'version', 'source', 'enabled', 'updatedAt']); string(w.path); text(w.content); string(w.version); member(w.source, ['default', 'user']); bool(w.enabled)
            if (w.updatedAt !== null && (typeof w.updatedAt !== 'number' || !Number.isFinite(w.updatedAt) || w.updatedAt < 0)) fail() }
          if (t.moteArchive !== undefined) { const a = record(t.moteArchive); member(a.state, ['active', 'archived', 'unknown']); if (a.state === 'unknown') text(a.issue); else string(a.version) } }
        array(p.topics, topic); array(p.motes, topic); break
      }
      case 'notebook.ls': case 'notebook.apply': {
        record(p, method === 'notebook.ls' ? ['state', 'libraryId'] : ['state'])
        if (method === 'notebook.ls' && (input.withLibrary === true ? p.libraryId !== null && !isNotebookAddressId(p.libraryId) : p.libraryId !== undefined)) fail()
        const state = parseNotebookState(p.state)
        if (method === 'notebook.apply') {
          string(input.operationId)
          const operation = state.operations[input.operationId as string]
          if (!operation || operation.fingerprint !== notebookFingerprint(input.change) ||
            credentials && (operation.actor.kind !== 'agent' || operation.actor.id !== credentials.agentSessionId)) fail()
        }
        break
      }
      case 'notebook.inspect': {
        record(p, ['state', 'libraryId', 'notebook', 'pages', 'trail', 'recordedOperation', 'storageOperation', 'resourceChanges', 'conversionIssues', 'content', 'titleOperation', 'copyOperation'])
        const state = parseNotebookState(p.state)
        const { storageOperation, resourceChanges, conversionIssues, content, titleOperation, copyOperation, libraryId, ...knowledge } = p
        const observationInput = parseNotebookObservationParams(input, true)
        if (libraryId !== observationInput.libraryId) fail()
        if (copyOperation !== undefined) {
          if (!observationInput.operationId) fail()
          if (copyOperation !== null) {
            const copy = record(copyOperation, ['operationId', 'status', 'fileWrite', 'noteId', 'resource', 'change'])
            const fileWrite = copy.fileWrite
            if (copy.operationId !== observationInput.operationId || !isNotebookAddressId(copy.noteId) ||
                !['confirmed', 'unconfirmed', 'not-applied'].includes(String(fileWrite)) ||
                (copy.status === 'registered' ? fileWrite === 'not-applied' || !Object.hasOwn(state.operations, String(copy.operationId))
                  : copy.status !== (fileWrite === 'confirmed' ? 'file-saved' : fileWrite))) fail()
            try {
              const change = parseNotebookCopy(copy.change)
              if (change.noteId !== copy.noteId || noteProvenanceResourceKey(change.resource) !== noteProvenanceResourceKey(copy.resource as NoteResource) ||
                  copy.status === 'registered' && state.operations[String(copy.operationId)]?.fingerprint !== notebookFingerprint(change)) fail()
            } catch { fail() }
          }
        }
        if (titleOperation !== undefined) { if (!observationInput.operationId) fail(); try { parseNoteTitleInspection(titleOperation, observationInput.operationId!) } catch { fail() } }
        if (observationInput.content === true) { const body = parseNoteContentObservation(content); if (body.noteId !== observationInput.noteId || body.libraryId !== libraryId || !noteContentInCatalogScope(state, body)) fail() }
        else if (content !== undefined) fail()
        if (notebookFingerprint(knowledge) !== notebookFingerprint(inspectNotebook(state, input))) fail()
        if (storageOperation !== undefined && storageOperation !== null) { const original = parseNotesStorageOperationInspection(storageOperation); if (input.operationId !== undefined && original.operationId !== input.operationId) fail() }
        if (resourceChanges !== undefined) {
          if (!Array.isArray(resourceChanges)) fail()
          for (const value of resourceChanges as unknown[]) {
            const change = record(value, ['noteId', 'from', 'to', 'conversion']); string(change.noteId)
            for (const original of [change.from, change.to]) {
              record(original, ['hostId', 'workspaceId', 'workspacePath', 'path'])
              try { noteProvenanceResourceKey(original as NoteResource) } catch { fail() }
            }
            if (change.conversion !== undefined) {
              const conversion = record(change.conversion, ['sourceRevision', 'targetRevision'])
              for (const value of [conversion.sourceRevision, conversion.targetRevision]) if (typeof value !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(value)) fail()
            }
          }
        }
        if (conversionIssues !== undefined) {
          if (!Array.isArray(conversionIssues)) fail()
          for (const value of conversionIssues as unknown[]) {
            const issue = record(value, ['noteId', 'resource', 'code', 'message'])
            if (issue.noteId !== null) string(issue.noteId)
            string(issue.code); string(issue.message)
            if (issue.resource !== null) {
              record(issue.resource, ['hostId', 'workspaceId', 'workspacePath', 'path'])
              try { noteProvenanceResourceKey(issue.resource as NoteResource) } catch { fail() }
            }
          }
        }
        break
      }

      case 'notebook.scan': { parseNoteCorpusResult(p, parseNoteCorpusParams(input)); break }
      case 'notebook.graph': { parseNotebookGraph(p, parseNotebookObservationParams(input)); break }
      case 'notebook.resolve': { parseNotebookResolveResult(p, parseNotebookResolveParams(input)); break }

      case 'project.ls': {
        record(p, ['revision', 'projects', 'topics'])
        count(p.revision, true)
        if (p.revision === 0) fail()
        const projects: Record<string, unknown>[] = []
        const members = new Map<string, {
          topics: Set<string>; hostId: unknown; category: boolean; directories?: Set<string>; owned?: Set<string>; legacyOwned?: string[]
        }>()
        const seen = new Set<string>()
        const keys = (v: unknown): Set<string> => {
          const ids = new Set<string>()
          array(v, item => {
            string(item)
            if (ids.has(item as string)) fail()
            ids.add(item as string)
          })
          return ids
        }
        array(p.projects, item => {
          const row = record(item, ['spaceId', 'hostId', 'name', 'directoryPath', 'projectId', 'categoryId', 'zoneIds', 'directoryZoneIds', 'topicZoneIds', 'ownedTopicZoneIds'])
          string(row.spaceId); string(row.hostId); text(row.name); string(row.directoryPath)
          if (row.categoryId !== undefined) string(row.categoryId)
          if (row.projectId !== undefined) string(row.projectId)
          if (input.spaceId !== undefined && input.spaceId !== row.spaceId || members.has(row.spaceId as string)) fail()
          const zones = keys(row.zoneIds), topics = keys(row.topicZoneIds)
          for (const id of topics) if (!zones.has(id)) fail()
          const base = { topics, hostId: row.hostId, category: row.categoryId !== undefined }
          if (row.projectId === undefined && row.directoryZoneIds === undefined && row.ownedTopicZoneIds === undefined) {
            // An older peer did not report directory capabilities. Do not infer them from a display binding.
            const legacyOwned: string[] = []
            members.set(row.spaceId as string, { ...base, legacyOwned })
            projects.push({ ...row, directoryZoneIds: [], ownedTopicZoneIds: legacyOwned })
          } else {
            if (row.projectId === undefined && !base.category) fail()
            const directories = keys(row.directoryZoneIds), owned = keys(row.ownedTopicZoneIds)
            for (const id of directories) if (!zones.has(id)) fail()
            for (const id of owned) if (!topics.has(id)) fail()
            members.set(row.spaceId as string, { ...base, directories, owned })
            projects.push(row)
          }
        })
        array(p.topics, item => {
          const row = record(item, ['topicId', 'zoneId', 'spaceIds', 'ownerSpaceId', 'source', 'title', 'archived', 'hostId', 'workspaceId', 'directoryPath', 'materials'])
          string(row.topicId); string(row.zoneId); string(row.workspaceId); string(row.ownerSpaceId, true)
          string(row.hostId, true); string(row.directoryPath, true); member(row.source, ['directory', 'managed'])
          if (row.title !== null) text(row.title)
          if (row.archived !== null) bool(row.archived)
          const id = row.zoneId as string, owners = keys(row.spaceIds)
          if (seen.has(id) || row.ownerSpaceId !== null && !owners.has(row.ownerSpaceId as string) ||
              input.spaceId !== undefined && !owners.has(input.spaceId as string)) fail()
          if (row.source === 'directory' && (!isProjectTopic({ topicId: row.topicId, title: row.title, archived: row.archived }) ||
              projectTopicZoneId(row.topicId as string) !== id)) fail()
          const owner = row.ownerSpaceId === null ? undefined : members.get(row.ownerSpaceId as string)
          if (owner && row.hostId !== null && owner.hostId !== row.hostId) fail()
          if (row.source === 'managed') {
            const address: unknown = JSON.parse(id)
            if (!Array.isArray(address) || typeof address[0] !== 'string' || !address[0] || homeZoneId(address[0]) !== id ||
                row.ownerSpaceId !== null && row.hostId === null || owner?.legacyOwned && !owner.category) fail()
          }
          for (const space of owners) {
            if (input.spaceId !== undefined && space !== input.spaceId) continue
            const project = members.get(space) ?? fail()
            if (!project.topics.delete(id)) fail()
            if (project.owned && project.owned.has(id) !== (space === row.ownerSpaceId)) fail()
            if (project.directories?.has(id) && (row.source !== 'directory' || project.hostId !== row.hostId || row.directoryPath === null)) fail()
            if (space === row.ownerSpaceId) project.legacyOwned?.push(id)
          }
          if (row.materials !== undefined && input.materials !== true) fail()
          if (row.materials != null) {
            const address = record(row.materials, ['path', 'overview', 'template'])
            const expected = projectTopicMaterials(row.source as 'managed' | 'directory', row.topicId as string)
            if (!row.hostId || !row.directoryPath || !(row.topicId as string).trim() || !expected || address.path !== expected.path ||
                address.overview !== expected.overview || address.template !== expected.template) fail()
          }
          seen.add(id)
        })
        if (p.revision === null && (members.size || seen.size)) fail()
        for (const { topics } of members.values()) if (topics.size) fail()
        return { ...p, projects }
      }
      case 'space.project-topic.create': {
        const fields = ['spaceId', 'sourceZoneId', 'topicId', 'title', 'expectedRevision']
        const target = record(input, fields)
        record(p, [...fields, 'zoneId', 'revision', 'diskDurability'])
        string(p.spaceId); string(p.sourceZoneId); count(p.expectedRevision)
        if (!isProjectTopic({ topicId: p.topicId, title: p.title }) || fields.some(field => p[field] !== target[field]) ||
          p.zoneId !== projectTopicZoneId(p.topicId as string) || p.revision !== (p.expectedRevision as number) + 1 || p.diskDurability !== 'confirmed') fail()
        break
      }
      case 'space.state':
      case 'name.confirm':
      case 'space.commit': {
        record(p,['state'])
        if (p.state === null && method === 'space.state') break
        const state = record(p.state,['schemaVersion','revision','graph','nameCommit'])
        if (state.schemaVersion !== 1) fail(); count(state.revision)
        if ((state.revision as number) < 1) fail()
        if (state.nameCommit !== undefined) {
          const ack = record(state.nameCommit, ['operationId', 'target', 'applied', 'diskDurability', 'issue'])
          string(ack.operationId); const target = record(ack.target, ['kind', 'id']); string(target.kind); string(target.id)
          bool(ack.applied); member(ack.diskDurability, ['confirmed', 'unconfirmed']); if (ack.issue !== null) text(ack.issue)
        }
        assertAgentMuxSpatialGraph(state.graph); break
      }
      case 'name.history': {
        record(p, ['records', 'nextCursor', 'coverage', 'diskAcknowledgement']); array(p.records, item => parseNameChangeRecord(item)); string(p.nextCursor, true); member(p.coverage, ['spatial', 'host']); member(p.diskAcknowledgement, ['not-observed']); break
      }
      case 'space.resolve': {
        record(p,['region','locations'])
        const graph = {spaces:[],zones:[],tabs:[],regions:p.region === null ? [] : [p.region],bindings:[],layouts:{},tabLayouts:{},resources:{}}
        assertAgentMuxSpatialGraph(graph)
        if (p.region !== null && record(p.region).tabId !== record(params).tabId) fail()
        array(p.locations,item => { const l = record(item); if (l.tabId !== record(params).tabId || !p.region || l.regionId !== record(p.region).regionId) fail() })
        break
      }
      case 'space.agent-locations': {
        record(p, ['runtimeId', 'catalog'])
        const request = rpcRecord(params)
        const result = parseRpcControlResult('space.ls', { catalog: p.catalog }, { target: {} }) as unknown as import('./public-rpc.js').AgentMuxRpcResult<'space.ls'>
        const sessions = new Set(request.agentSessionIds as string[])
        if (p.runtimeId !== request.runtimeId || result.catalog.regions.some(region => !region.agentSessionId || !sessions.has(region.agentSessionId) ||
          region.kind !== 'agent' || region.execution?.hostId !== 'local' || region.execution.runtimeId !== undefined && region.execution.runtimeId !== p.runtimeId)) fail()
        break
      }
      case 'system.endpoint': { record(p, ['protocol', 'framing', 'endpoint', 'connection', 'publication', 'methods']); if (p.methods !== undefined && (!Array.isArray(p.methods) || p.methods.some(method => !isAgentMuxRpcMethod(method)) || new Set(p.methods).size !== p.methods.length)) fail(); if (p.publication !== null) parseControlEndpointState(p.publication); member(p.connection, ['responded']); if (p.protocol !== 'jsonrpc-2.0' || p.framing !== 'json-lines') fail()
        const endpoint = record(p.endpoint); member(endpoint.transport, ['unix', 'http', 'ssh', 'tailcat', 'relay']); if (endpoint.transport === 'relay') { parseConnectionOffer(endpoint.offer) }
        else if (endpoint.transport === 'tailcat') { string(endpoint.address); string(endpoint.keyFile) }
        else string(endpoint.transport === 'unix' ? endpoint.path : endpoint.transport === 'http' ? endpoint.url : endpoint.host); break }
      case 'system.relay.inspect': parseAgentMuxRelayInspection(value); break
      case 'system.subscription.cancel': record(p, ['disposed']); bool(p.disposed); break
      case 'system.storage': {
        const p = record(value, ['status', 'run', 'runtime', 'observedAt', 'storage', 'message'])
        const request = rpcRecord(params), run = record(p.run, ['runId']), runtime = record(p.runtime)
        if (run.runId !== request.runId || runtime.hostId !== request.hostId) fail()
        string(run.runId); string(runtime.instanceId); string(runtime.buildIdentity); count(runtime.protocolVersion); count(p.observedAt)
        member(p.status, ['observed', 'unsupported'])
        if (p.status === 'unsupported') { text(p.message); if (p.storage !== undefined) fail(); break }
        if (p.message !== undefined) fail()
        const storage = record(p.storage, ['memory', 'persistence', 'policy'])
        const memory = record(storage.memory, ['firstAvailableByte', 'latestOutputByte'])
        count(memory.firstAvailableByte); count(memory.latestOutputByte)
        if ((memory.firstAvailableByte as number) > (memory.latestOutputByte as number)) fail()
        if (storage.persistence !== null) {
          const owner = record(storage.persistence, ['firstFailure', 'storageFailure', 'actorStopped', 'queuedAppendCommands', 'offeredByte', 'confirmedByte'])
          if (owner.firstFailure !== null) text(owner.firstFailure)
          if (owner.storageFailure !== null) parseAgentMuxStorageFailure(owner.storageFailure)
          bool(owner.actorStopped)
          for (const key of ['queuedAppendCommands', 'offeredByte', 'confirmedByte']) count(owner[key])
        }
        const policy = record(storage.policy, ['memoryPerRunBytes', 'memorySharedBytes', 'replayPerRunBytes', 'replaySharedBytes',
          'databaseBytes', 'walCheckpointBytes', 'terminalHistoryRows', 'terminalCheckpointBytes'])
        for (const key of ['memoryPerRunBytes', 'memorySharedBytes', 'replayPerRunBytes', 'replaySharedBytes',
          'databaseBytes', 'walCheckpointBytes', 'terminalHistoryRows', 'terminalCheckpointBytes']) count(policy[key])
        break
      }
      case 'system.doctor': {
        record(p, ['ok', 'host', 'runtime', 'runtimeAction', 'runtimeStorage', 'runtimeStorageUnavailable', 'hosts', 'agents', 'integration']); bool(p.ok)
        const host = record(p.host); if (host.kind !== 'local') fail(); bool(host.reachable)
        for (const key of ['hostId', 'buildIdentity', 'runtimeInstanceId', 'error', 'action']) { if (host[key] !== null) text(host[key]) }
        count(host.protocolVersion, true); const hosts = record(p.hosts); member(record(hosts.local).status, ['available', 'unavailable']); if (record(hosts.remote).status !== 'not-checked') fail()
        array(p.agents, item => { const a = record(item); string(a.id); string(a.label); string(a.executable); member(a.probe, ['found', 'missing', 'unverifiable', 'blocked']); record(a.capabilities); record(a.hook); record(a.hookInstallation); record(a.acp) })
        if (record(p.integration).hookIngress !== 'authenticated-loopback') fail()
        for (const key of ['runtimeAction', 'runtimeStorageUnavailable']) if (p[key] !== null) text(p[key])
        for (const key of ['runtime', 'runtimeStorage']) if (p[key] !== null) record(p[key])
        break
      }
      case 'agent.output': fail() // Only subscription initial + ordered notifications are public.
      default: fail()
    }
    return p
  } catch (error) {
    if (error instanceof AgentMuxError && error.code === 'CONTROL_PROTOCOL_ERROR') throw error
    return fail()
  }
}

import * as controlCodec from './control-codec.js'
function controlResult(operation: string, result: Record<string, unknown>): void {
  controlCodec.parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: 'rpc-core-observation', operation, ok: true, result })
}

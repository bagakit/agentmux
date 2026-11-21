import { parseAgentCreationCancellation, type AgentCreationCancellationInput, type AgentCreationCancellationResult } from './agent-creation-cancellation.js'
import { goalApprovalObservation, parseGoalApprovalAttribution } from './goal-approval.js'
import { parseCreationResolveInput, type AgentMuxCreationResolveInput } from './agent-creation-resolution.js'
import { assertPreparedAgentBinding } from './agent-prepared-resume.js'
import { snapshotRecoveryFile, snapshotRecoverySqlite, recoveryDigest, type RecoverySource, type RecoverySourceMember, type RecoveryGap } from './storage-recovery.js'
import { coreJournalRecoverySource } from './storage-recovery-sources.js'
import { parseInputInitialization } from './agent-initialization.js'
import { invalidateSubagentSource, agentHasActiveSubagents, agentSubagentActivityUnconfirmed, subagentScopeMatches } from './agent-subagent-state.js'
import { parseAgentOpenLaunchFields } from './agent-open-contract.js'
import { parseAgentTakeoverProvenance } from './agent-takeover.js'
import { NativeCreationAdmission } from './native-creation-admission.js'
import { parseTerminalCreationRetire, parseTerminalCreationInspect, type TerminalCreationInspect, type TerminalCreationInspection } from './terminal-creation.js'
import { parseTerminalControl, parseTerminalControlInspect, parseTerminalControlResult, terminalInputBytes, type TerminalControlRequest, type TerminalControlReceipt, type TerminalControlInspect, type TerminalStopResult } from './terminal-control.js'
import { parseRunControlActor, type RunControlContext } from './run-control-context.js'
import { captureExecutorInvocation, readExecutorInvocation } from './agent-executor-invocation.js'
import { readContinuityExecutor } from './agent-session-recovery/executor.js'
import { RunControlOperations } from './run-control-operations.js'
import { parseAgentInformationInspect, parseAgentInformationSnapshot, type AgentInformationInspect, type AgentInformationInspection, type AgentInformationSnapshot } from './agent-information.js'
import { parseAgentConfigurationInspect, parseAgentConfigurationSet, parseAgentConfigurationSnapshot,
  type AgentConfigurationInspect, type AgentConfigurationInspection, type AgentConfigurationReceipt, type AgentConfigurationSnapshot } from './agent-configuration.js'
import { parsePostureSet, parsePostureInspect, postureControlDigest, type PostureInspect, type PostureInspection, type PostureReceipt } from './agent-posture.js'
import type { AgentMuxAgentCreateInput, AgentMuxHostAgentCreateInput, AgentMuxTerminalCreateInput, AgentMuxAgentPromptInput, AgentMuxSessionQuestionReplyInput, AgentMuxAgentMessageInput, AgentMuxAgentInteractionInput, AgentMuxAgentPostureInput, AgentMuxAgentRespawnInput, AgentMuxAgentAttachment, AgentMuxClientOptions, AgentMuxAgentRuntimeStatus } from './client-contract.js'
import { parseScheduledInputRecoverySource, type ScheduledInputRecoverySource } from './continuous-progress-input.js'
import { agentSessionHasCreationKey, agentSessionRetirementRevision } from './agent-session-store.js'
import { nativeSnapshotSigningKey } from './native-snapshot-key.js'
import { decodeNativeSnapshotCursor } from './native-snapshot-cursor.js'
import { NativeSourceSnapshots } from './native-source-snapshot.js'
import { parseConversationSnapshotInput, type ConversationSnapshotInput, type ConversationSnapshotReleaseInput, type ConversationSnapshotPage, type ConversationSnapshotReleaseResult } from './conversation-snapshot.js'
import { parseAgentSessionUsageInput, SESSION_USAGE_UNMEASURED, type AgentSessionUsageInput, type AgentSessionUsagePage } from './agent-session-usage.js'
import { parseAgentSessionRecordInput, deletedAgentSessionRecord,
  type AgentSessionRecordInput, type AgentSessionRecordDeleteInput, type AgentSessionRecordInspection, type AgentSessionRecordDeletionReceipt } from './agent-session-record.js'
import { setImmediate as yieldRecordWriter, setTimeout as waitForInputStorage } from 'node:timers/promises'
import { bindAgentInputClaimStore, withAgentInputClaimLease } from './agent-input-claim-lease.js'
import { parseHostEnvironment, parseHostEnvironmentSelector, parseSelectedHostEnvironment,
  type AgentMuxHostEnvironment, type AgentMuxHostEnvironmentSelector, type AgentMuxSelectedHostEnvironment } from './host-environment.js'
import { AgentWorkspaceDirectory } from './agent-workspace-directory.js'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { parseWorkspaceTrustPreparation, type AgentWorkspaceTrustPreparation } from './workspace-trust-preparation.js'
import { parseAutomaticInputSource, sameAutomaticInputSource } from './automatic-input-source.js'
import { decodePreparedRun } from './prepared-run.js'
import { isTerminalMouseReportPayload } from './terminal-input-protocol.js'
import { executionHelperTerminalLaunch, parseAgentExecutionNotices } from './agent-execution-helper.js'
import { AgentExecutionJournal } from './agent-execution/journal.js'
import { AgentExecutionHelperStore } from './agent-execution-helper-store.js'
import { parseAgentToolExecutionBinding } from './agent-tool-execution.js'
import { parsePreparedAuthorProfile, publicAuthorProfile } from './author-profile.js'
import { parseAgentInputChangesRead, type AgentInputChangesRead, type AgentInputChangesPage } from './agent-input-changes.js'
import { resolveAgentInputImages, readOriginalInputImage, parseAgentInputResourceRead, inputImageMatches, type AgentInputResourceOwner, type AgentInputResourceRead, type AgentInputResourceResult } from './agent-input-resource.js';
import { originalMessageInputKey, parseMessageParticipantSelection, messageHasParticipant } from './agent-message-query.js'
import { validateMessageFieldRead } from './agent-message-field.js'
import { readMessageField } from './agent-message-field-reader.js'
import type { AgentMuxMessageRead, AgentMuxMessageReadRequest, AgentMuxMessageFieldRead, AgentMuxMessageReadView, AgentMuxMessageFieldPage } from './agent-message-query.js'
import { lifecycleDiagnosticSource, lifecycleObserved } from './lifecycle-diagnostic.js'
import { parsePreparedTerminal, parsePreparedTerminalStop, type AgentMuxPreparedTerminal, type AgentMuxPreparedTerminalStop } from './terminal-preparation.js'
import { TerminalRecoveryOwner } from './terminal-recovery-owner.js'
import { parseTerminalRecoveryInput, type AgentMuxTerminalRecoveryInput, type AgentMuxTerminalRecoveryResult } from './terminal-recovery.js'
import type { AgentMuxCreationRuntime, AgentMuxTerminalCreationRetirement, AgentMuxTerminalCreationRetirementObservation } from './terminal-creation-retirement.js'
import { AgentSessionRecoveryService } from './agent-session-recovery/service.js'
import { retryAgentCreationResources, type AgentCreationResourceContext } from './agent-creation-resource-retry.js'
import { parseCreationContinueInput, type AgentMuxCreationContinueInput, type AgentMuxCreationContinueReceipt } from './agent-creation-continue.js'
import type { AgentMuxAgentResumeInput, AgentMuxAgentReopenInput } from './agent-session-recovery/resume-contract.js'
import { captureLaunchPath, runRef, safeId, terminalHandshakeOperationIdentity, terminalInitialPromptReadinessIdentity, terminalEnvironment } from './agent-runtime-helpers.js'
import { parseExternalConversationReference, parseExternalConversationAuthority, externalConversationAuthor, externalConversationRecordId, type AgentExternalConversationAuthorityPort, type AgentExternalConversationReceipt, type AgentExternalConversationReference } from './external-conversation.js'
import { mintObjectId } from './object-id.js'
import type { ReadingDiagnosticRecord, ReadingDiagnosticReason } from './reading-diagnostic.js'
import { CoreReadingDiagnosticSource } from './reading-diagnostic-source.js'
import { CoreStartupDiagnosticJournal } from './startup-diagnostic-journal.js'
import { parseStartupDiagnosticTarget, type AgentStartupDiagnosticExactTarget, type AgentStartupDiagnosticRecentTarget } from './startup-diagnostic.js';
import { unavailableDiagnosticEvidence } from '@agentmux/diagnostic-evidence'
import type { ReadingDiagnosticExactTarget, ReadingDiagnosticFindParams, ReadingDiagnosticFindResult } from './reading-diagnostic-query.js'
import { runAgentMessageBroadcast, type AgentMuxMessageBroadcastInput, type AgentMuxMessageBroadcastReceipt } from './agent-message-broadcast.js'
import { AgentMuxMessageNotifications, automaticNotification } from './agent-message-notifications.js'
import { MoteInputOwner, type AutomaticInputOpportunity } from './mote/input-owner.js'
import { moteInputObservationId, moteInputMember, type MoteInputOrigin, type MoteInputInspection } from './mote/input.js';
import type { AgentMuxMessageNotification, AgentMuxMessageNotificationStatus } from './agent-message-notification.js'
import { isMessageNotificationInput } from './agent-message-notification.js'
import { parseTerminalFrontendObservation, type AgentTerminalFrontend } from './agent-terminal-frontend.js'
import { type AgentMuxAgentRestartIdentity, type AgentMuxAgentRestartInput, type AgentMuxAgentRestartInspection } from './agent-session-recovery/restart-contract.js'
import { confirmNativeInputAdoption, confirmNativeInputAdoptions } from './native-input-adoption.js'
import { parseAgentInputMailboxRead, type AgentInputMailboxRead, type AgentInputMailboxPage, type AgentInputMailboxItem } from './agent-input-mailbox.js'
import { classifyExecutable, executorUnavailableError, type AgentExecutableProbeContext } from './executable-probe.js'
import { unconfirmedExecutableObservation } from './executable-observation.js'
import { parseAgentExternalMessageAuthor, parseAgentExternalInteractionAuthor } from './external-author.js'
import { parseNativeConversationCheckpoint, parseNativeConversationChangesPage, type NativeConversationCheckpoint, type NativeConversationChangesPage } from './session-history-changes.js'
import type { AgentSessionHistoryItem } from './types.js'
import type { AgentConversationReadPage, ConversationRef } from './conversation.js'
import { readAgentConversation as readUnifiedConversation, conversationCheckpoint as cutUnifiedConversation, readConversationChanges as readUnifiedChanges,
  conversationReadNativeSource, ConversationReaderState, type ConversationReaderPort } from './conversation-reader.js'
import { parseConversationRef, parseConversationCheckpointInput, parseConversationChangesInput, parseConversationWatchInput, parseConversationViewReleaseInput, parseConversationWatchOpening, parseConversationObservation, parseConversationFrontier, parseConversationCheckpoint,
  type ConversationTimelineReadInput, type ConversationReadOptions, type ConversationCheckpointInput, type ConversationCheckpointPage, type ConversationChangesInput,
  type ConversationChangesPage, type ConversationObservation, type ConversationObservationHandle, type ConversationWatchInput, type ConversationViewReleaseInput, type ConversationViewReleaseResult } from './conversation-changes.js'
import { SessionHistoryObservationPool } from './session-history-observation-pool.js'
import { createInputPerformanceRecorder, hostedCarrierPerformance, readInputObservation, readInputObservationField, type InputObservationReference, type ClientPerformanceDiagnostics, type InputPerformanceHandle, type InputPerformanceWork } from './performance-diagnostics.js'
import { DeliveryAttemptStore } from './delivery-attempt-store.js'
import { deliveryFailure, newDeliveryLogId, type DeliveryAttempt, type DeliveryAttemptLookup, type DeliveryInputPhase } from './delivery-attempt.js'
import type { AgentMuxRunStorageObservation } from './run-storage-observation.js'

import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import {
  AgentMuxAcpBridge,
  type AgentMuxAcpBinding
} from './acp-adapter.js'
import { normalizeNativeSessionId, normalizeNativeTranscriptPath, matchesProviderNativeSessionTarget } from './agent-native-locator.js'
import { captureAgentNativeSessionIdentity } from './agent-native-session-capture.js'
import { normalizeAgentInteractionResponse } from './agent-interaction.js'
import { currentNativeMainHook, hasCurrentNativeMainBinding, hasSelectedNativeTarget, nativeTargetSourceUnconfirmed, resolveNativeSessionWitness } from './agent-native-source.js'
import { parseAgentNativeSessionConfirmation } from './agent-native-session-confirmation.js'
import { parseAgentNativeResumeSource } from './agent-native-sessions.js'
import { nativeCatalogIssue } from './providers/native-session-catalog-files.js'
import { retainedHookEnvironment } from './providers/shared.js'
import { prepareManagedHookRuntime, type ManagedHookRuntime } from './managed-hook-runtime.js'
import { agentForkIdentityReminder, assertAgentForkSource, parseAgentForkSource } from './agent-fork.js';
import { agentInteractionActiveRequest, agentInteractionResponseUnavailableReason, agentInteractionResponseSettled, agentInteractionRequestTarget } from './agent-interaction-state.js'
import { normalizeLaunchOptionSelection } from './agent-launch-option.js';
import {
  AgentProviderRegistry,
  resolveAgentExecutable,
  splitLaunchPromptByDelivery,
  type AgentProvider,
  type AgentManagedHookPlanContext,
  type AgentProviderHookNormalizationContext,
  type AgentProviderPromptExecutionContext
} from './agent-provider.js'
import { createDefaultAgentMuxPluginRegistry } from './agent-plugin.js';
import { normalizeNativeHook, nextSubagentSessions, projectNativeHookToolFields, projectNativeHookToolInvocation, nativeHookHasSubagentSubject } from './hook-normalizer.js'
import { eventNamesCanReopenTurn, resolveHookEventName } from './agent-hook-event.js'
import { classifyRunExit, type AgentMuxRunExitReason } from './agent-run-exit.js'
import {
  hookEventUpdatesSemanticStatus,
  hookTurnPhaseAfter,
  type HookTurnPhase
} from './hook-turn-phase.js'
import { runBoundedReconnect } from './ctxmux-reconnect.js'
import { judgeReconnectFlap, shouldClearFlapLedger } from './ctxmux-reconnect-budget.js'
import { AgentSessionObservationRetries, sessionObservationSource,
  type SessionObservationKind, type SessionObservationTarget } from './session-observation-retry.js'
import { normalizeMessageChannel } from './message-origin.js'
import { normalizeOperationDevice } from './operation-device.js'
import { readAmuxTriggerNote, type AmuxTriggerKind } from './amux-protocol-definition.js'
import { composeAgentLaunchPrompt, composeAgentPrompt } from './agent-outbound-message.js';
import { parseBrowserInputContext, parseBrowserInputContextSource } from './browser-input-context.js'
import { parseAgentInputContextCaptureReference, type AgentInputContextCaptureProof } from './agent-input-context-capture.js'
import { resolveAgentInputContextCapture } from './agent-input-context-capture-resolve.js'
import { hookBindingIdentity, hashAgentCapability, issueAgentCapability, resolveCapabilityAuthor, type AgentCapabilityBinding } from './agent-capability.js'
import { planDiscussion } from './agent-discussion.js'
import { agentSpawnContext, type AgentMuxSpawnCreator } from './agent-spawn.js'
import { parseAgentSpawnQuery, type AgentMuxSpawnQuery, type AgentMuxSpawnPage } from './agent-spawn-query.js'
import {
  DurableAgentMuxMessageQueue,
  validateAgentMuxMessageEnvelope,
  type AgentMuxDeliveryBatch,
  type AgentMuxDeliveryAcknowledgement,
  type DurableAgentMuxMessage,
  type AgentMuxMessageEnvelope
} from './agent-global-message-queue.js'
import { sessionSemanticResumeSourceRuns, originalInputResumeEnvironment } from './agent-session-resume-sources.js'
import { renderAgentMuxMessageEnvelope } from './agent-message-render.js'
import { agentInputSubmissionStatus, agentInputJournalKey, agentInputDeliveryKey, validateAgentInputWaitRef, isHumanPromptAdmission, isRestorableLocalPromptInput,
  type AgentInputJournalIntent, type AgentInputJournalEntry, type AgentInputSelector, type AgentInputSubmissionReceipt,
  type AgentInputWaitRef, type AgentInputWaitStopReceipt, type AgentInputSavedEnvironment, type AgentInputCallContext, type AgentRawInputCallContext } from './agent-input-wait.js'
import { answerAsk, cancelAsk, type AgentAsk } from './agent-ask.js'
import {
  AGENT_TERMINAL_CAPABILITY_PERSIST_FAILED,
  AGENT_TERMINAL_HANDSHAKE_FAILED,
  AGENT_TERMINAL_HANDSHAKE_TIMEOUT,
  AGENT_TERMINAL_HANDSHAKE_UNCONFIRMED,
  classifyTerminalHandshakeFailure,
  degradedInputCursor,
  terminalHandshakeExitError
} from './agent-terminal-handshake-outcome.js'
import {
  handOff,
  type Dispatch,
  type DispatchEventKind,
  type DispatchObservation,
  type DispatchIdentityDiagnostic,
  type DispatchPage,
  type HandoffResult
} from './agent-handoff.js'
import { advanceDelivery, type AgentThread } from './agent-message.js'
import type { AgentMuxExecutorProbeResult } from './control.js'
import { AgentMuxClientEventPublisher } from './client-event-publisher.js'
import { observeMessageJournal } from './agent-message-observer.js'
import { nativeInputSourceId } from './native-input-correlation.js'
import { assertAgentInputEpoch, optionalInputEpoch, agentPromptCondition, agentPromptInputId, agentPromptNotApplied, validateAgentPromptAdmissionIntent, validateAgentPromptCondition, validateAgentPromptInputKey, type AgentPromptAdmissionIntent, type AgentPromptInputKey } from './agent-prompt-condition.js';
import { parseScheduledPromptHistoryRequest, type ScheduledPromptHistoryRequest, type ScheduledPromptHistory } from './scheduled-prompt-history.js';
import { agentTurnCompletionIdentity, agentTurnEndEvidence, agentNativeTurnEnd, nativeTurnEndScopeMatches, agentNativeInteractionEnd, nativeInteractionEndScopeMatches, cloneSession, sameNativeHandle, sameRun } from './agent-session-identity.js'
import { finalPromptNativeResult, promptNativeResult, queuedPromptNativeResult } from './prompt-native-result.js'
import { transitionAgentSemanticStatus, activityEvidenceSupersedes, nextActivityEvidenceRevision } from './agent-semantic-state.js'
import { agentEvidenceStale, observeAgent, currentAgentSemanticStatus } from './agent-status-freshness.js';
import { runDisplayState } from './agent-run-status.js'
import { AgentScreenEvidenceStore } from './screen-evidence.js'
import {
  AgentPromptSubmissionCoordinator,
  observePromptInput,
  promptPreparationFailure,
  beginPromptPreparationPhase,
  completePromptPreparationPhase,
  promptPreparationObservationDetail,
  type AgentPromptInputControl,
  type AgentPromptTransportQualification,
  type AgentPromptProtocolInputBoundary
} from './prompt-submission.js'
import { CTXMUX_COMMIT, CTXMUX_VERSION, CtxmuxRunAdapter, type CtxmuxAdapterAttachment, type CtxmuxAdapterEvent, type CtxmuxAdapterRun, type CtxmuxAdapterStopOperation, type CtxmuxEndpointObservation, type CtxmuxAdapterInputChannel } from './ctxmux-run-adapter.js'
import { supportedCtxmuxArtifactPlatform } from './runtime-paths.js'
import { AgentMuxError, storageCapacityFailure } from './errors.js'
import { parseAgentStopIdentity, type AgentMuxAgentStopAdmission, type AgentMuxAgentStopIdentity, type AgentMuxAgentStopInspection, type AgentMuxAgentStopReceipt,
  type AgentMuxAgentStopRecord, type AgentMuxAgentStopRuntime, type AgentMuxAgentStopStage, type AgentMuxAgentStopStageName,
  type AgentMuxStopSupersededResume } from './agent-stop-receipt.js'
import { agentCreationNotAppliedError, finishAgentCreationCleanup } from './agent-creation-failure.js'
import { parseSessionHistoryResourceOptions, SESSION_HISTORY_IMAGE_MAX_BYTES } from './session-history-resource.js'
import { readRecordedFile, readRecordedImage, readRecordedMarkdownImage } from './session-history-resource-read.js'
import { nativeContentSnapshotBacking, nativeContentSnapshotBacked, isNativeContentReference, nativeContentNeedsRevalidation, readNativeContentResource, revalidateNativeContentReference } from './native-history-content.js'
import { readAgentSessionHistory, type AgentSessionHistoryReadInput, type AgentSessionHistoryReadPage } from './session-history-reader.js'
import { deriveAgentSessionId, mintAgentSessionId } from './agent-session-id.js'
import { AgentMuxFileAgentSessionStore, AgentMuxSessionDurabilityError, loadAgentSessionMetadata, loadSessionHistorySources, type AgentMuxAgentSessionStore, type AgentMuxMetadataTimelineResult, type AgentMuxLifecycleReservation, type AgentMuxPreparedCreation } from './agent-session-store.js';
import { normalizeAgentInteractionRequest, parseAgentCreationSpatialIntent } from "./agent-session-codec.js";
import { agentLifecycleOperationIdentity } from "./agent-session-identity.js";
import {
  AgentMuxAgentSessionRegistry,
  type AgentMuxAgentSessionLookup
} from './agent-session-registry.js'
import { type AgentMuxAgentContinuityInput, type AgentMuxAgentContinuityResult } from './agent-session-recovery/continuity-contract.js'
import { type AgentMuxContinuityControlInput, type AgentMuxContinuityControlResult } from './agent-session-recovery/control-contract.js'
import type { AgentMuxContinuityLaunchInput, AgentMuxContinuityMessageInput } from './agent-session-recovery/continuity-contract.js'
import { normalizePromptInputIntent } from './prompt-submission-record.js'
import { AgentHookServer, type AgentHookBinding } from './hook-server.js'
import { AgentManagedHookInstaller, type AgentHostExecutorHookTarget, type AgentHostExecutorHookResult, type AgentManagedHookInspection, type AgentManagedHookPlan } from './managed-hook-installer.js'
import { groupProviderHookScopes, managedHookHealth, managedHookInspectionFailure, managedHookObservation, unsupportedManagedHook,
  type AgentHostProviderHookList, type AgentHostProviderHookListInput, type AgentHostProviderHookResult, type AgentHostProviderHookScope,
  type AgentHostProviderHookTarget } from './host-provider-hooks.js'
import { defaultAgentMuxControlSocketPath, defaultAgentMuxMessageQueuePath, defaultAgentMuxStateDirectory, defaultCtxmuxStateDirectory, resolveCoreBinPath } from './runtime-paths.js'
import {
  projectAgentMuxRuntimeSubjects,
  type AgentMuxRuntimeProjection,
  type AgentMuxRuntimeSubject,
  type AgentMuxRuntimeSubjectTarget
} from './runtime.js'
import { agentTimelineMutationFromAcpEvent } from './session-timeline.js'
import { acceptsAgentActivityState, advanceAgentActivityCommit, agentActivityTimelineItem } from './agent-activity-state.js'
import type { AgentActivityObservation, AgentSemanticState, AgentActivityState, AgentCapabilitySnapshot, AgentCatalogEntry, AgentExecutorId, AgentProviderId, AgentMuxAgentPasteInput, AgentMuxAgentWriteInput, AgentMuxAgentSession, AgentMuxAgentCreationInspection, AgentNativeActivityEvent, AgentCurrentActivity, AgentMuxNativeSessionConfirmationInput, AgentMuxNativeSessionConfirmation, AgentPromptMessageContent, AgentMuxClientEvent, AgentMuxClientEventListener, AgentMuxClientEventListenerOptions, AgentMuxObservationOrigin, AgentMuxInteractionRequest, AgentMuxInteractionResponse, AgentMuxInteractionOperationReceipt, AgentMuxRun, AgentMuxRunAppliedSize, AgentMuxRunAttachment, AgentMuxRunAttachmentView, AgentMuxRunDataEvent, AgentMuxRunInputAck, AgentMuxRunInputData, AgentMuxRunInputOperation, AgentMuxRunRef, AgentMuxStoredAgentSession, AgentMuxRuntimeDiagnostics, AgentMuxRuntimeIdentity, AgentMuxRuntimeResourceSnapshot, AgentNativeSessionHandle, AgentNativeResumeSource, AgentNativeSessionCatalog, AgentNativeSessionCandidate, AgentNativeHistoryReadOptions, AgentProviderSessionHistoryPage, AgentNativeHistoryResourceReadOptions, AgentProviderSessionHistoryResourceReadResult, AgentSessionHistoryMetadata, AgentSessionHistoryPage, AgentSessionHistoryPageOptions, AgentSessionHistoryResourceReadOptions, AgentSessionHistoryResourceReadResult, AgentSessionQuestionReplyReceipt, AgentSessionHistorySource, AgentSessionHistoryDescriptor, AgentSessionHistoryObservation, AgentSessionHistoryObservationOptions, AgentSessionHistoryObservationHandle, AgentTerminalCapabilityState, AgentTerminalOutputChannelState, AgentTimelineItem, AgentTimelineMutation, AgentTimelineSnapshot, AgentStatus, NativeHookEnvelope } from './types.js';
import { normalizeSessionHistoryPage, SESSION_HISTORY_TIMEOUT_MS, watchSessionHistoryProgress } from './session-history.js'
import type { GoalTicketSigner } from '@agentmux/demand/goal-ticket-crypto'
import { AgentMuxCreationAuthority, agentCreationIntentDigest } from './agent-creation-authority.js'
import { moteGroupLinkedThreadIdentity } from './mote/group-member-origin.js'
import { moteGroupReplyInputDigest, type MoteGroupReplyInputReceipt, type MoteGroupThreadBinding, type MoteGroupThreadRequest } from './mote/group-thread-call.js'
import { messagePacketDigest, parseSignedMessage, parseMessageApprovalCandidate, parseMessageReadAuthority, parseFederatedThread, parseSignedDispatchEvent, dispatchEventDigest,
  type AgentMuxSignedMessage, type AgentMuxMessageParticipant, type AgentMuxMessageReadAuthority, type AgentMuxFederatedThread,
  type AgentMuxSignedDispatchEvent, type AgentMuxDispatchEventSubmission, type AgentMuxRecipientInboxReceipt } from './agent-message-federation.js'
import type { AgentMuxMessageApplication } from './agent-message-envelope.js'
import type { AgentMuxCreationOrigin } from './agent-creation-admission.js';
import type { AgentMuxHostExecutorOwner } from './executor-owner.js'
import type { AgentContextWindowUsage, AgentExecutorConfig } from './types.js'
import type { AgentMuxHostExecutorConfigureInput, AgentMuxHostExecutorRemoveInput } from './executor-contract.js'

/** Zero means no authoritative observation has been recorded. */
const unobservedTimestamp = 0


const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const TERMINAL_HANDSHAKE_TIMEOUT_MS = 10_000
// A local event annotation, never serialized or retained as another Session fact owner.
const localSessionObservation = Symbol('local-session-observation')
type LocalSessionObservation = 'terminalOutputChannel' | 'terminalCapability'
function permissionNativeTurnEnd(session: AgentMuxStoredAgentSession, request: Extract<AgentMuxInteractionRequest, { kind: 'permission' }>) {
  const hook = request.permissionHook
  return request.agentSessionId === session.agentSessionId && request.evidence.run?.runId === session.run.runId &&
    session.nativeHandle?.kind === 'provider' && hook?.nativeSessionId === session.nativeHandle.sessionId
    ? agentNativeTurnEnd(session, hook.nativeTurnId) : undefined
}

type NativeHistoryBinding = {
  sourceHostId: string
  session: AgentSessionHistoryMetadata
  provider: AgentProvider
  executorOptions: Pick<AgentSessionHistoryPageOptions, 'commandOverride' | 'args' | 'env'>
  handle: Extract<AgentNativeSessionHandle, { kind: 'provider' }>
  readonly transient: boolean
  matches(current: AgentSessionHistoryMetadata, hostId: string, run?: AgentMuxRunRef): boolean
  assertCurrent(): Promise<void>
}
type NativeHistoryObservationResource = { controller: AbortController; binding: NativeHistoryBinding | null }

const PROVIDER_READ_MAX_CONCURRENT = 4
const AGENTMUX_CLI_PATH = resolveCoreBinPath('amux')

type AgentCreationAdmission = { intentDigest: string; origin?: AgentMuxCreationOrigin; threadId?: string; executorRevision?: string }
type AgentCreationExecution = AgentCreationResourceContext & {
  signal: AbortSignal
  sources?: { author: AgentMuxStoredAgentSession | undefined; creator: AgentMuxStoredAgentSession | undefined }
  initialEnvelope?: Parameters<DurableAgentMuxMessageQueue['append']>[0]
  assertHostCurrent?: () => Promise<void>
}
type AgentStopAdmission = {
  session: AgentMuxAgentSession
  reservation: Extract<AgentMuxLifecycleReservation, { kind: 'stop' }>
  stopOperation: CtxmuxAdapterStopOperation
  operationId: string
  admission: Exclude<AgentMuxAgentStopAdmission, 'joined'>
  stages: AgentMuxAgentStopStage[]
}
type AgentCloseoutInputProof = { agentSessionId: string; expectedRun: AgentMuxRunRef; sourceMessageId: string;
  cut: Awaited<ReturnType<DurableAgentMuxMessageQueue['readCloseoutInputCut']>> }
type AgentCloseoutInput = { state: 'clear'; proof: AgentCloseoutInputProof } | { state: 'pending' | 'other-work' | 'unknown' }
type AgentStopAdmissionScope = <T>(reserve: () => Promise<T>) => Promise<T>

type TakeoverCreationContribution = { takeover?: import('./agent-takeover.js').AgentTakeoverProvenance }
type LocalHostAgentCreateInput = AgentMuxHostAgentCreateInput & TakeoverCreationContribution & Pick<AgentMuxAgentCreateInput, 'initialMessage'> & {
  creationCaller: NonNullable<AgentMuxAgentCreateInput['creationCaller']>
}
type ActiveAgentCreation = {
  kind: 'direct' | 'host' | 'local-host'
  wake?: () => boolean
  input: (AgentMuxAgentCreateInput | AgentMuxHostAgentCreateInput | LocalHostAgentCreateInput) & TakeoverCreationContribution
  agentSessionId?: string
  controller: AbortController
  pending: ReturnType<AgentMuxClient['createAgentWithDelivery']>
}

export function hostAgentCreationIntent(input: AgentMuxHostAgentCreateInput): string {
  const { initialMessageAdmission: _proof, ...intent } = input
  return agentCreationIntentDigest(intent)
}

const INPUT_STORAGE_RETRY_DELAYS = [150, 600, 2_400, 9_600] as const
const INPUT_INTAKE_RETRY_DELAYS = [...INPUT_STORAGE_RETRY_DELAYS, 9_600, 9_600, 9_600] as const
function isInputStorageFailure(error: unknown, depth = 0): boolean {
  if (depth > 4 || typeof error !== 'object' || error === null) return false
  const { code, cause } = error as { code?: unknown; cause?: unknown }
  return code === 'MESSAGE_QUEUE_UNAVAILABLE' || code === 'MESSAGE_QUEUE_BACKPRESSURE' ||
    code === 'AGENT_SESSION_STORE_UNAVAILABLE' || code === 'AGENT_SESSION_STORE_DURABILITY_UNCONFIRMED' ||
    code === 'AGENT_SESSION_STORE_BUSY' || code === 'AGENT_SESSION_STORE_LIMIT' ||
    isInputStorageFailure(cause, depth + 1)
}

function canWaitForInputStorage(error: unknown): boolean {
  return Boolean(storageCapacityFailure(error)) || error instanceof AgentMuxError &&
    (error.storageFailure?.sqlitePrimaryCode === 5 || error.storageFailure?.sqlitePrimaryCode === 14 ||
      error.code === 'AGENT_SESSION_STORE_BUSY')
}

function inputStorageRetryDelay(error: unknown, retries: number): number | undefined {
  if (canWaitForInputStorage(error)) return INPUT_STORAGE_RETRY_DELAYS[Math.min(retries, INPUT_STORAGE_RETRY_DELAYS.length - 1)]
  return isInputStorageFailure(error) ? INPUT_STORAGE_RETRY_DELAYS[retries] : undefined
}

function creationIntentDigest(input: Pick<AgentMuxAgentCreateInput, 'creationCaller' | 'initialMessage'> & object, agentSessionId: string, executorId: string, createOperationId: string,
  author?: AgentMuxStoredAgentSession, creator?: AgentMuxStoredAgentSession): string {
  const { initialMessage, creationCaller, ...intent } = input
  return agentCreationIntentDigest({ ...intent, agentSessionId, executorId, createOperationId,
    ...(creationCaller && (!author || creator!.agentSessionId !== author.agentSessionId || creator!.run.runId !== author.run.runId)
      ? { creationCaller: { agentSessionId: creator!.agentSessionId, run: creator!.run } } : {}),
    ...(initialMessage ? { initialMessage: { callerAgentSessionId: author!.agentSessionId, run: author!.run, threadId: initialMessage.threadId } } : {}) })
}

function creationPromptConfirmed(creation: NonNullable<AgentMuxAgentSession['creation']>,
  contextRequested = creation.agentMuxContext !== undefined): boolean {
  return (!contextRequested || creation.agentMuxContext === 'confirmed') &&
    (creation.initialPrompt === 'not-requested' || creation.initialPrompt === 'confirmed')
}

/** Bind only the original Start receipt; this is never native input acceptance. */
function bindInitialInput(input: AgentMuxContinuityLaunchInput | undefined, agentSessionId: string,
  run: AgentMuxRunRef): AgentMuxContinuityLaunchInput | undefined {
  if (!input) return
  return { ...structuredClone(input), key: { kind: 'prompt', agentSessionId, expectedRun: { ...run }, submissionId: input.input.submissionId },
    ...(input.delivery === 'launch' ? { state: 'launch-carried' as const,
      receipt: { kind: 'runtime-launch' as const, operationId: input.lifecycleOperationId, run: { ...run }, observedAt: Date.now() } } : {}) }
}

/** Byte syntax only: neither the entry kind nor a mouse encoding authenticates a human action. */
function rawInputBytePattern(data: AgentMuxRunInputData, byteLength: number): 'mouse-sgr' | 'mouse-legacy' | 'other' {
  if (byteLength > 48) return 'other'
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  if (bytes.length === 6 && bytes[0] === 27 && bytes[1] === 91 && bytes[2] === 77 &&
      bytes.subarray(3).every(byte => byte >= 32) &&
      (typeof data !== 'string' || data.length === byteLength)) return 'mouse-legacy'
  if (bytes.every(byte => byte < 128)) {
    const match = /^\x1b\[<\d{1,10};\d{1,10};\d{1,10}[Mm]$/u.exec(Buffer.from(bytes).toString('ascii'))
    if (match?.[0].length === byteLength) return 'mouse-sgr'
  }
  return 'other'
}

function rawInputCancellationDetail(session: AgentMuxAgentSession, data: AgentMuxRunInputData,
  operationId: string, inputKind: 'write' | 'paste' | 'posture') {
  const byteLength = typeof data === 'string' ? Buffer.byteLength(data, 'utf8') : data.byteLength
  return Object.freeze({ agentSessionId: session.agentSessionId, runId: session.run.runId, operationId, inputKind,
    encoding: typeof data === 'string' ? 'utf8' as const : 'binary' as const,
    byteLength, bytePattern: rawInputBytePattern(data, byteLength), phase: 'before-input-lane' as const,
    expectedByte: null, acknowledgementAtCancellation: 'not-attempted' as const,
    confirmedInputBytesAtCancellation: 0, eventualOutcome: 'unknown' as const })
}

/**
 * Normalize the one transport error which has a precise meaning inside the terminal handshake.
 *
 * CtxMux may report a vanished Run from any of the handshake's three I/O phases (attach/replay,
 * the post-replay status boundary, or the capability Input write). Keeping this mapping at the
 * handshake boundary gives the public connect loop one stable, Session-scoped classification while
 * lifecycle callers can still fail closed on the resulting `AGENT_TERMINAL_HANDSHAKE_FAILED`.
 */
function mapVanishedTerminalHandshakeRun(error: unknown): unknown {
  if (error instanceof AgentMuxError && error.code === 'STALE_AGENT_SESSION_BINDING' &&
      error.cause instanceof AgentMuxError && error.cause.code === 'CTXMUX_run_not_found') error = error.cause
  if (!(error instanceof AgentMuxError) || error.code !== 'CTXMUX_run_not_found') return error
  const mapped = new AgentMuxError(
    'Agent Run disappeared before its terminal capability query was observed.',
    AGENT_TERMINAL_HANDSHAKE_FAILED,
    error.detail
  )
  // Keep the transport error available to diagnostics without leaking its transport-specific code
  // into the public handshake contract.
  mapped.cause = error
  return mapped
}

function interactionReceiptPatch(session: AgentMuxStoredAgentSession, operationId: string,
  patch: Partial<AgentMuxInteractionOperationReceipt>): AgentMuxStoredAgentSession {
  const original = session.interactionOperations?.[operationId]
  if (!original) return session
  return { ...session, interactionOperations: { ...session.interactionOperations,
    [operationId]: { ...original, ...patch } } }
}

function digestInteractionResponse(response: AgentMuxInteractionResponse): string {
  return createHash('sha256').update(JSON.stringify(response)).digest('base64url')
}

/**
 * 把内核观察到的一条 run 投影成对外的 `AgentMuxRun`。纯函数：退出原因由调用方给。
 *
 * 唯一的调用方是 `AgentMuxClient.projectRun`，它从 `endedRuns` 台账取那个原因。之所以拆成「纯函数 +
 * 一处取值」而不是让 11 个调用点各带一个 `exitReason` 实参：那样每处都要手抄一次「从台账取值」，漏抄
 * 一处，那条路上的退出原因就静默退化成缺席，而 tsc 对可选字段缺席一言不发——正是本条缺陷的形状。
 */
/** One ended Run in the ledger: why it exited (undefined for an interruption) and when Core first saw it end. */
type EndedRun = { exitReason: AgentMuxRunExitReason | undefined; endedAt: number }

function projectRunWith(
  ended: EndedRun | undefined,
  run: CtxmuxAdapterRun,
  agentSession?: AgentMuxAgentSession
): AgentMuxRun {
  // An ended Run carries the time it ended: that is the fact's own time, and projecting it again must
  // not move it to now. A running Run has no transition time; its observedAt is this observation.
  const exitReason = ended?.exitReason
  const observedAt = run.state.type !== 'running' && ended ? ended.endedAt : Date.now()
  return {
    runId: run.runId,
    kind: agentSession ? 'agent' : 'terminal',
    providerId: agentSession?.providerId ?? null,
    executorId: agentSession?.executorId ?? null,
    agentSessionId: agentSession?.agentSessionId ?? null,
    workspacePath: run.workspacePath ?? agentSession?.workspacePath ?? '',
    pid: run.pid,
    state: run.state.type,
    cols: run.cols,
    rows: run.rows,
    observedAt,
    latestOutputBytes: run.latestOutputBytes,
    acceptedInputBytes: run.acceptedInputBytes,
    nativeService: run.nativeService,
    ...(run.state.type === 'exited'
      ? {
          exitCode: run.state.code,
          ...(run.state.signal === null ? {} : { exitSignal: run.state.signal }),
          // 退出原因只在 exited 时在场：分类本身只对 exited 有定义（interrupted 不参与）。
          ...(exitReason === undefined ? {} : { exitReason })
        }
      : run.state.type === 'interrupted'
        ? { interruptionReason: run.state.reason }
        : {})
  }
}


type AgentInputLane = {
  admission: Promise<void>
  pending: Set<Promise<void>>
  running?: InputPerformanceHandle
  renderObservations: Set<AgentInputObservation>
}

type AgentRawInputDispatch = {
  channel: CtxmuxAdapterInputChannel
  waitForEarlier(): Promise<void>
  releaseAdmission(): void
}

type AgentInputObservation = {
  run: AgentMuxRunRef
  controller: AbortController
  protocolInput?: AgentPromptProtocolInputBoundary
}

type TerminalFrontendWatch = {
  key: string; controller: AbortController; attempt?: AbortController; observer?: { dispose(): void }; pending: Promise<boolean>; frontend?: AgentTerminalFrontend
  retry?: ReturnType<typeof setTimeout>; failures: number; ready: Set<() => void>
}

type RawInputCall = { signal: AbortSignal; check(): void; author?: () => void | Promise<void> }

type InputStartupRead = {
  target: string
  controller: AbortController
  result: Promise<import('./agent-input-wait.js').AgentInputWaitReason | null | undefined>
}

type InputWaitingContext = {
  ref: AgentInputWaitRef
  input: AgentMuxAgentPromptInput
  authorAgentSessionId?: string
  authority?: import('./prompt-submission.js').AgentPromptInputAuthority
  messageContinuation?: boolean
  continueGate?: true
  controller: AbortController
  runtimeWake: boolean
  sessionWake: boolean
  observedTarget?: string
  requested: boolean
  active: boolean
  sequence: number
  backgroundOrder: 'ordinary' | 'priority' | 'protected'
  storageRetries?: number
  storageRetry?: ReturnType<typeof setTimeout> | undefined
}

type InputWaitAdmission = Pick<InputWaitingContext, 'authorAgentSessionId' | 'authority' | 'messageContinuation'> & {
  continueGate?: boolean
  /** A row returned by the original journal; dispatch still rechecks the current record. */
  committed?: AgentInputJournalEntry
}

type WaitingPromptControls = Pick<AgentPromptInputControl, 'authorizeDispatch' | 'nativeIdleOnly' | 'handoff' | 'assertTerminalStartup'> & {
  sourceKey?: AgentPromptInputKey
  deliveryKey?: AgentPromptInputKey
  frozen?: NonNullable<AgentMuxStoredAgentSession['promptCompletionAdmission']>['intent']
}

class TerminalStartupPending extends AgentMuxError {
  constructor() {
    super('The original terminal is still initializing.', 'AGENT_TERMINAL_STARTUP_PENDING', undefined,
      { disposition: 'not_applied', confirmedInputBytes: 0 })
  }
}

export class AgentMuxClient {
  private readonly hostExecutorOwner: AgentMuxHostExecutorOwner | undefined
  private readonly inputResources: AgentInputResourceOwner | undefined
  private readonly sessionExecutorConfiguration: AgentMuxClientOptions['sessionExecutorConfiguration']
  private readonly creationAuthority: AgentMuxCreationAuthority | undefined

  private requireCreationAuthority(): AgentMuxCreationAuthority {
    if (!this.creationAuthority) throw new AgentMuxError('This Core has no semantic creation authority.', 'CONTROL_UNAVAILABLE')
    return this.creationAuthority
  }

  async agentCreationAuthority() { return await this.requireCreationAuthority().identity() }
  /** Host composition only. The Runtime key and signing capability do not cross RPC. */
  async prepareGoalTicketSigner(owner: { runtimeId: string; namespace: string }): Promise<GoalTicketSigner> {
    return this.requireCreationAuthority().prepareGoalTicketSigner(owner)
  }
  async agentMessageAuthority() { return await this.requireCreationAuthority().identity() }
  /** A linked Thread proves its own Group operation without exporting its capability or original input text. */
  async attestMoteGroupThreadCall(input: { caller: { agentSessionId: string; capability: string }; binding: MoteGroupThreadBinding;
    request: MoteGroupThreadRequest; expectedRun: AgentMuxRunRef }): Promise<import('./mote/group-thread-call.js').MoteGroupThreadProof> {
    const { caller, binding, request, expectedRun } = input
    const { agentSessionId, createOperationId } = moteGroupLinkedThreadIdentity(binding.member)
    const author = await this.authorizeRetainedAgentCaller(caller.capability, caller.agentSessionId)
    if (author.hostId !== 'local' || author.agentSessionId !== agentSessionId || author.creation?.createOperationId !== createOperationId ||
        !sameRun(author.run, expectedRun) || request.params.groupId !== binding.member.group.groupId)
      throw new AgentMuxError('This operation requires the original local Group Thread and Run.', 'CONTROL_PERMISSION_DENIED')
    let inputReceipt: MoteGroupReplyInputReceipt | undefined
    if (request.method === 'space.mote.group.reply') for (const runId of sessionSemanticResumeSourceRuns(author)) {
      const key = { kind: 'prompt' as const, agentSessionId, expectedRun: { runId }, submissionId: request.params.inputOperationId }
      // Missing or unreadable observation still permits A to read the same already committed reply.
      // Only a confirmed original Core input qualifies a new publication.
      const receipt = await this.inspectAgentInput({ key }, caller).catch(() => null)
      const fact = receipt?.admission?.admission?.intent?.message ?? receipt?.admission?.launch?.message
      if (receipt?.persistence === 'confirmed' && ['admitted', 'terminal-confirmed', 'launch-carried'].includes(receipt.status) &&
          isDeepStrictEqual(receipt.key, key) && typeof fact?.userContent === 'string' && typeof fact.systemContext === 'string') {
        inputReceipt = { key, contentDigest: moteGroupReplyInputDigest(fact.userContent, fact.systemContext) }
        break
      }
    }
    const current = await this.authorizeRetainedAgentCaller(caller.capability, caller.agentSessionId)
    if (!sameRun(current.run, expectedRun)) throw new AgentMuxError('The original Group Thread changed during this request.', 'CONTROL_PERMISSION_DENIED')
    return await this.requireCreationAuthority().attestMoteGroupThreadProof({ member: binding.member, target: binding.groupAuthority,
      agentSessionId, runId: author.run.runId, method: request.method, requestDigest: agentCreationIntentDigest(request), ...(inputReceipt ? { inputReceipt } : {}) })
  }
  async listTrustedMessageSources() { return this.requireCreationAuthority().listTrustedMessageSources() }
  async trustMessageSource(input: import('./agent-message-federation.js').AgentMuxMessageTrustInput, principal?: import('./agent-creation-admission.js').AgentMuxCreationUserPrincipal) {
    if (!principal) throw new AgentMuxError('Message-source trust requires the authenticated user at the original target.', 'AGENT_MESSAGE_TRUST_PERMISSION_REQUIRED')
    return this.requireCreationAuthority().trustMessageSource(input, principal)
  }

  /** Save a source-bound local reply when the original peer is retired, without scheduling input. */
  async retainRetiredLocalReply(input: { caller: { agentSessionId: string; capability: string }; expectedRun: AgentMuxRunRef;
    sourceMessageId: string; sourceAuthor: { agentSessionId: string; runId: string }; threadId: string;
    operationId: string; messageId: string; text: string; application: AgentMuxMessageApplication },
    context: { signal?: AbortSignal; assertCurrent?(): void | Promise<void> } = {}): Promise<boolean> {
    const retired = await this.store.readRetiredAgentSession(input.sourceAuthor.agentSessionId)
    if (!retired) return false
    const author = await this.currentStoredAgentSession(input.caller.agentSessionId)
    this.resolveMessageAuthor(input.caller.capability, author.agentSessionId, author)
    const source = await this.messageQueue.readByMessageId(input.sourceMessageId)
    const envelope = source?.envelope
    if (source?.deliveryMode !== 'reference' || !envelope || envelope.sender.kind !== 'agent-session' ||
        envelope.sender.agentSessionId !== input.sourceAuthor.agentSessionId || envelope.senderRunId !== input.sourceAuthor.runId ||
        envelope.threadId !== input.threadId ||
        envelope.recipientSessionId !== author.agentSessionId || envelope.recipient.kind !== 'agent-session' ||
        envelope.recipient.agentSessionId !== author.agentSessionId || !sameRun(author.run, input.expectedRun) ||
        !sessionSemanticResumeSourceRuns(author).includes(envelope.recipientRunId!) || !envelope.senderRunId)
      throw new AgentMuxError('The original local reply source or worker Run is unconfirmed.', 'MESSAGE_PARTICIPANT_MISMATCH')
    const identity = await this.agentMessageAuthority()
    const runtimeId = identity.runtimeId
    if (retired.hostId !== 'local' || retired.recordDeletion || retired.run.runId !== envelope.senderRunId ||
        envelope.senderSessionId !== retired.agentSessionId ||
        [envelope.senderRuntimeId, envelope.recipientRuntimeId].some(id => id !== undefined && id !== runtimeId))
      throw new AgentMuxError('The original retired reply target is unconfirmed. Keep the original reply and its source.', 'MESSAGE_RECIPIENT_MISMATCH')
    const target = { runtimeId, agentSessionId: retired.agentSessionId, runId: retired.run.runId }
    const original = await this.messageQueue.readByOperationId(input.operationId)
    const payload = { envelope: validateAgentMuxMessageEnvelope({
      schema: 'agentmux.a2a.v1', messageId: input.messageId, operationId: input.operationId,
      createdAt: original?.envelope.createdAt ?? Date.now(), sender: { kind: 'agent-session', agentSessionId: author.agentSessionId },
      senderSessionId: author.agentSessionId, senderRunId: author.run.runId, senderRuntimeId: runtimeId,
      recipient: { kind: 'agent-session', agentSessionId: target.agentSessionId }, recipientSessionId: target.agentSessionId,
      recipientRunId: target.runId, recipientRuntimeId: runtimeId, workspaceId: null, threadId: envelope.threadId,
      correlationId: envelope.messageId, replyTo: envelope.messageId, body: input.text, application: input.application,
    }), execution: 'default' as const, sourceChannel: 'api' as const }
    const provenance = original?.provenance ?? await this.requireCreationAuthority().attestMessage(
      { agentSessionId: author.agentSessionId, runId: author.run.runId }, target, messagePacketDigest(payload), identity.fingerprint)
    context.signal?.throwIfAborted()
    await context.assertCurrent?.()
    await this.messageQueue.append({ ...payload.envelope, execution: payload.execution, sourceChannel: payload.sourceChannel },
      { deliveryMode: 'reference', inboxOnly: true, provenance, reauthorize: async () => {
        context.signal?.throwIfAborted()
        const current = await this.authorizeAgentCaller(input.caller.capability, author.agentSessionId)
        if (!sameRun(current.run, author.run)) throw new AgentMuxError('The original reply author Run changed.', 'AGENT_CAPABILITY_STALE_RUN')
      } })
    return true
  }

  /** Sign and retain one exact outbox intent. A network carrier never becomes its author. */
  async prepareFederatedMessage(input: { caller: { agentSessionId: string; capability: string }; target?: AgentMuxMessageParticipant;
    targetKeyFingerprint?: string; recipientInputEpoch?: string;
    expectedRun?: AgentMuxRunRef;
    replySourceMessageId?: string; text: string; operationId: string; messageId: string; threadId?: string; correlationId?: string; replyTo?: string;
    application?: AgentMuxMessageApplication; sourceChannel?: import('./types.js').AgentMessageChannel },
    context: Pick<AgentInputCallContext, 'requestSignal' | 'assertCurrent'> = {}): Promise<{ packet: AgentMuxSignedMessage; receipt: import('./agent-global-message-queue.js').AgentMuxMessageReceipt }> {
    const author = await this.currentStoredAgentSession(input.caller.agentSessionId)
    this.resolveMessageAuthor(input.caller.capability, input.caller.agentSessionId, author)
    const identity = await this.agentMessageAuthority()
    let target = input.target, targetKeyFingerprint = input.targetKeyFingerprint, threadId = input.threadId ?? input.messageId, correlationId = input.correlationId ?? input.messageId, replyTo = input.replyTo ?? null
    if (input.replySourceMessageId) {
      const source = await this.messageQueue.readByMessageId(input.replySourceMessageId)
      if (!source?.provenance || source.deliveryMode === 'outbox' || source.envelope.recipientRuntimeId !== identity.runtimeId || source.envelope.recipientSessionId !== author.agentSessionId ||
          !sessionSemanticResumeSourceRuns(author).includes(source.envelope.recipientRunId!)) throw new AgentMuxError('Reply requires this authenticated Session and its original received Run or a confirmed semantic successor. Inspect the original Session recovery and source; healthy input remains available.', 'MESSAGE_PARTICIPANT_MISMATCH')
      target = source.provenance.source; threadId = source.envelope.threadId; correlationId = source.envelope.messageId; replyTo = source.envelope.messageId
      targetKeyFingerprint = source.provenance.sourceKeyFingerprint
      if (input.threadId !== undefined && input.threadId !== threadId || input.correlationId !== undefined && input.correlationId !== correlationId || input.replyTo !== undefined && input.replyTo !== replyTo) throw new AgentMuxError('Reply lineage conflicts with the original signed message.', 'MESSAGE_RECIPIENT_MISMATCH')
    }
    if (replyTo && !input.replySourceMessageId) {
      const source = await this.messageQueue.readByMessageId(replyTo)
      const proof = source?.provenance
      const sent = proof?.source.runtimeId === identity.runtimeId && proof.source.agentSessionId === author.agentSessionId
      const actor = sent ? proof?.source : proof?.target, peer = sent ? proof?.target : proof?.source
      if (!proof || actor?.runtimeId !== identity.runtimeId || actor.agentSessionId !== author.agentSessionId ||
          !sessionSemanticResumeSourceRuns(author).includes(actor.runId) || peer?.runtimeId !== target?.runtimeId || peer?.agentSessionId !== target?.agentSessionId ||
          source!.envelope.threadId !== threadId) throw new AgentMuxError('Reply requires the original signed thread and a confirmed semantic successor of its participant. Inspect the original Session recovery; healthy input remains available.', 'MESSAGE_PARTICIPANT_MISMATCH')
    }
    if (!target || !targetKeyFingerprint) throw new AgentMuxError('The exact remote participant and approved target key are required.', 'MESSAGE_RECIPIENT_MISMATCH')
    if (input.expectedRun && input.expectedRun.runId !== target.runId) throw new AgentMuxError('The explicit recipient Run conflicts with this original signed target. No new outbox was saved.', 'MESSAGE_RECIPIENT_MISMATCH')
    const original = await this.messageQueue.readByOperationId(input.operationId) ?? await this.messageQueue.readByMessageId(input.messageId)
    const envelope: AgentMuxMessageEnvelope = { schema: 'agentmux.a2a.v1', operationId: input.operationId, messageId: input.messageId,
      createdAt: original?.envelope.createdAt ?? Date.now(), sender: { kind: 'agent-session', agentSessionId: author.agentSessionId },
      recipient: { kind: 'agent-session', agentSessionId: target.agentSessionId }, threadId, correlationId, replyTo, workspaceId: null,
      senderSessionId: author.agentSessionId, senderRunId: original?.envelope.senderRunId ?? author.run.runId, senderRuntimeId: identity.runtimeId,
      recipientSessionId: target.agentSessionId, recipientRunId: target.runId, recipientRuntimeId: target.runtimeId, body: input.text,
      ...(input.recipientInputEpoch===undefined?{}:{recipientInputEpoch:optionalInputEpoch(input.recipientInputEpoch).inputEpoch}),
      ...(input.application === undefined ? {} : { application: input.application }) }
    const payload = { envelope: validateAgentMuxMessageEnvelope(envelope), execution: 'default' as const, sourceChannel: normalizeMessageChannel(input.sourceChannel ?? 'api') }
    if (original?.provenance && original.provenance.targetKeyFingerprint !== targetKeyFingerprint) throw new AgentMuxError('The original message target key is frozen. Keep its original operation.', 'AGENT_MESSAGE_TARGET_MISMATCH')
    const provenance = original?.provenance ?? await this.requireCreationAuthority().attestMessage({ agentSessionId: author.agentSessionId, runId: author.run.runId }, target, messagePacketDigest(payload), targetKeyFingerprint)
    const packet = parseSignedMessage({ ...payload, provenance })
    const receipt = await this.messageQueue.append({ ...packet.envelope, execution: packet.execution, sourceChannel: packet.sourceChannel }, { deliveryMode: 'outbox', provenance,
      reauthorize: async () => {
        context.requestSignal?.throwIfAborted()
        await this.authorizeRetainedAgentCaller(input.caller.capability, author.agentSessionId)
        await context.assertCurrent?.()
      } })
    return { packet, receipt }
  }

  /** Verify the foreign Core's purpose-scoped authority before one original inbox append. */
  async intakeFederatedMessage(value: AgentMuxSignedMessage) {
    return this.intakeOriginalFederatedMessage(parseSignedMessage(value))
  }

  /** Public service supplies its current target-user authority in-process, never through Hosted invocation. */
  async approveFederatedMessage(value: import('./agent-message-federation.js').AgentMuxMessageApprovalCandidate,
    approval: { assertCurrent(): Promise<void>; signal?: AbortSignal }) {
    const { packet, sourcePublicKey } = parseMessageApprovalCandidate(value)
    await this.requireCreationAuthority().verifySingleMessageProof(packet.provenance, sourcePublicKey)
    return this.intakeOriginalFederatedMessage(packet, approval)
  }

  private async intakeOriginalFederatedMessage(packet: AgentMuxSignedMessage, approval?: { assertCurrent(): Promise<void>; signal?: AbortSignal }) {
    const identity = await this.agentMessageAuthority(), proof = packet.provenance
    const original = await this.messageQueue.readByMessageId(packet.envelope.messageId) ?? await this.messageQueue.readByOperationId(packet.envelope.operationId)
    // An exact original inbox receipt remains readable after its Run, pin or
    // connection changes. Reconciliation never notifies or submits it again.
    if (original?.deliveryMode === 'reference' && original.provenance && original.envelope.recipientRuntimeId === identity.runtimeId) {
      await approval?.assertCurrent()
      const receipt = await this.messageQueue.append({ ...packet.envelope, execution: packet.execution, sourceChannel: packet.sourceChannel }, {
        deliveryMode: 'reference', provenance: proof, ...(approval ? { reauthorize: async () => { approval.signal?.throwIfAborted() } } : {}) })
      return { ...receipt, recipientInbox: await this.attestFederatedInboxReceipt(receipt) }
    }
    if (!approval) await this.requireCreationAuthority().verifyMessageProof(proof)
    const target = await this.currentStoredAgentSession(proof.target.agentSessionId)
    const recipientRuns = sessionSemanticResumeSourceRuns(target)
    if (proof.target.runtimeId !== identity.runtimeId || target.hostId !== 'local' || !recipientRuns.includes(proof.target.runId) && !target.retiredRuns.some(run => run.runId === proof.target.runId)) throw new AgentMuxError('The signed message names another retained recipient Run. No input was retargeted.', 'MESSAGE_RECIPIENT_MISMATCH')
    const assertExactRun = (current: AgentMuxAgentSession) => {
      if (current.run.runId !== proof.target.runId || current.hostId !== 'local') throw new AgentMuxError(
        'The original remote request Run changed. Keep the exact request; no replacement Run received input.', 'AGENT_CAPABILITY_STALE_RUN')
    }
    if (approval || !packet.envelope.replyTo) assertExactRun(target)
    // Forwarded principal checks may cross a carrier. Finish that observation
    // before taking the journal lock, then use its cancellation fence at append.
    await approval?.assertCurrent()
    const receipt = await this.messageQueue.append({ ...packet.envelope, execution: packet.execution, sourceChannel: packet.sourceChannel }, { deliveryMode: 'reference', provenance: proof,
      ...(approval ? { inboxOnly: true } : {}),
      reauthorize: approval ? async () => {
        approval.signal?.throwIfAborted()
        assertExactRun(await this.currentStoredAgentSession(proof.target.agentSessionId))
        approval.signal?.throwIfAborted()
      } : async () => { await this.requireCreationAuthority().verifyMessageProof(proof) } })
    if (!recipientRuns.includes(proof.target.runId)) this.publisher.publish({ type: 'agent-error', agentSessionId: target.agentSessionId,
      code: 'A2A_NOTIFICATION_UNCONFIRMED', message: `The signed reply ${packet.envelope.messageId} is saved for its original Run. Its semantic recovery relationship to the current Run is unconfirmed; read this MID or inspect the original Session recovery. Healthy manual input remains available.`,
      evidence: { source: 'agentmux', observedAt: Date.now(), run: target.run } })
    // Saving the original reference never retargets its envelope. Only a confirmed
    // semantic successor may receive the notification; excluded history stays readable.
    if (!approval) this.messageNotifications.saved(target.agentSessionId)
    return { ...receipt, recipientInbox: await this.attestFederatedInboxReceipt(receipt) }
  }

  private async attestFederatedInboxReceipt(message: Pick<import('./agent-global-message-queue.js').DurableAgentMuxMessage, 'envelope' | 'sequence' | 'deliveryMode' | 'provenance' | 'sourceChannel'>): Promise<AgentMuxRecipientInboxReceipt> {
    const identity = await this.agentMessageAuthority(), packet = parseSignedMessage({ envelope: message.envelope, execution: 'default', sourceChannel: message.sourceChannel, provenance: message.provenance })
    if (message.deliveryMode !== 'reference' || packet.provenance.target.runtimeId !== identity.runtimeId || packet.provenance.targetKeyFingerprint !== identity.fingerprint) throw new AgentMuxError('Only the original target Core key can confirm this received inbox record. The original message remains readable.', 'AGENT_MESSAGE_TARGET_MISMATCH')
    return this.requireCreationAuthority().attestMessageInboxReceipt({ kind: 'recipient-inbox', messageId: packet.envelope.messageId,
      operationId: packet.envelope.operationId, intentDigest: packet.provenance.intentDigest, sequence: message.sequence, deliveryMode: 'reference', diskDurability: 'confirmed' })
  }

  /** Cryptographically confirmed target facts only; this never admits a message or changes Native delivery. */
  async recordFederatedInboxReceipt(receipt: AgentMuxRecipientInboxReceipt) { return this.messageQueue.recordPeerInbox(receipt) }

  async prepareFederatedRead(input: { caller?: { agentSessionId: string; capability: string }; sourceMessageId: string }): Promise<AgentMuxMessageReadAuthority> {
    const caller = input.caller ? await this.authorizeRetainedAgentCaller(input.caller.capability, input.caller.agentSessionId) : undefined, identity = await this.agentMessageAuthority()
    const source = await this.messageQueue.readByMessageId(input.sourceMessageId)
    if (!source?.provenance || source.envelope.senderRuntimeId !== identity.runtimeId || caller && source.envelope.senderSessionId !== caller.agentSessionId) throw new AgentMuxError('Only the original local source participant or trusted Host reader can synchronize this exact message.', 'MESSAGE_PARTICIPANT_MISMATCH')
    return this.requireCreationAuthority().attestMessageRead({ agentSessionId: source.provenance.source.agentSessionId, runId: source.provenance.source.runId }, source.provenance.target.runtimeId, source.envelope.messageId, source.provenance.intentDigest,
      caller ? { kind: 'agent', agentSessionId: caller.agentSessionId, runId: caller.run.runId } : { kind: 'host' }, source.provenance.targetKeyFingerprint)
  }

  async exportFederatedThread(value: AgentMuxMessageReadAuthority): Promise<AgentMuxFederatedThread> {
    const authority = parseMessageReadAuthority(value)
    await this.requireCreationAuthority().verifyMessageProof(authority)
    const thread = await this.messageQueue.readFederatedThread(authority.sourceMessageId)
    if (!thread.source.provenance || thread.source.provenance.intentDigest !== authority.sourceIntentDigest ||
      thread.source.envelope.senderRuntimeId !== authority.source.runtimeId || thread.source.envelope.senderSessionId !== authority.source.agentSessionId) throw new AgentMuxError('The signed read does not name this original source and its participant.', 'MESSAGE_PARTICIPANT_MISMATCH')
    if (authority.source.runId !== thread.source.envelope.senderRunId || authority.reader.kind === 'agent' && authority.reader.agentSessionId !== authority.source.agentSessionId) throw new AgentMuxError('This exact signed read does not retain the original source identity.', 'MESSAGE_PARTICIPANT_MISMATCH')
    const identity = await this.agentMessageAuthority()
    if (thread.source.deliveryMode !== 'reference' || thread.source.envelope.recipientRuntimeId !== identity.runtimeId) throw new AgentMuxError('Only the actual recipient Core can confirm this original inbox source.', 'MESSAGE_RECIPIENT_MISMATCH')
    const packet = (message: typeof thread.source) => parseSignedMessage({ envelope: message.envelope, execution: message.execution, sourceChannel: message.sourceChannel, provenance: message.provenance })
    return { source: packet(thread.source), replies: thread.replies.map(packet), ...(thread.dispatchEvents.length ? { dispatchEvents: thread.dispatchEvents } : {}),
      sourceReceipt: await this.attestFederatedInboxReceipt(thread.source), inboxReceipts: await Promise.all(thread.replies.filter(message =>
        message.deliveryMode === 'reference' && message.envelope.recipientRuntimeId === identity.runtimeId).map(message => this.attestFederatedInboxReceipt(message))) }
  }

  /** A source-authorized exact thread slice, never all pending messages or another journal. */
  async readFederatedOutbox(input: { sourceMessageId: string; caller?: { agentSessionId: string; capability: string } }) {
    const authority = await this.prepareFederatedRead(input), thread = await this.messageQueue.readFederatedThread(input.sourceMessageId)
    const packet = (message: typeof thread.source) => parseSignedMessage({ envelope: message.envelope, execution: message.execution, sourceChannel: message.sourceChannel, provenance: message.provenance })
    const parsed = parseFederatedThread({ source: packet(thread.source), replies: thread.replies.map(packet), dispatchEvents: thread.dispatchEvents })
    return { messages: parsed.replies.filter(message => message.provenance.source.runtimeId === authority.source.runtimeId),
      dispatchEvents: (parsed.dispatchEvents ?? []).filter(event => event.provenance.source.runtimeId === authority.source.runtimeId) }
  }

  async recordFederatedDispatchEvent(input: { capability: string; callerAgentSessionId: string; sourceMessageId: string; replyMessageId: string; kind: DispatchEventKind }): Promise<AgentMuxDispatchEventSubmission> {
    const caller = await this.currentStoredAgentSession(input.callerAgentSessionId), identity = await this.agentMessageAuthority()
    const author = this.resolveMessageAuthor(input.capability, input.callerAgentSessionId, caller)
    const [source, reply, original] = await Promise.all([this.messageQueue.readByMessageId(input.sourceMessageId), this.messageQueue.readByMessageId(input.replyMessageId),
      this.messageQueue.readOriginalDispatchEvent(input.sourceMessageId, input.replyMessageId)])
    if (!source?.provenance || !reply?.provenance) throw new AgentMuxError('A signed Dispatch report requires both original signed messages.', 'DISPATCH_MESSAGE_UNAVAILABLE')
    const actor = input.kind === 'cleanup' ? source.provenance.source : source.provenance.target
    const peer = input.kind === 'cleanup' ? source.provenance.target : source.provenance.source
    if (actor.runtimeId !== identity.runtimeId || actor.agentSessionId !== author || original && original.kind !== input.kind) throw new AgentMuxError('Only the exact original Runtime actor can report this Dispatch fact.', 'DISPATCH_PARTICIPANT_MISMATCH')
    let event = original?.authority
    if (!event) {
      if (!sessionSemanticResumeSourceRuns(caller).includes(actor.runId)) throw new AgentMuxError('The original Dispatch actor Run has no confirmed semantic recovery to this writer. Inspect the original Session recovery; source, reply and healthy input are retained.', 'AGENT_CAPABILITY_STALE_RUN')
      const payload = { schema: 'agentmux.agent-dispatch-event.v1' as const, sourceMessageId: input.sourceMessageId, replyMessageId: input.replyMessageId,
        sourceIntentDigest: source.provenance.intentDigest, replyIntentDigest: reply.provenance.intentDigest, kind: input.kind, at: original?.at ?? Date.now() }
      const provenance = await this.requireCreationAuthority().attestMessage({ agentSessionId: author, runId: caller.run.runId }, peer, dispatchEventDigest(payload),
        input.kind === 'cleanup' ? source.provenance.targetKeyFingerprint : source.provenance.sourceKeyFingerprint)
      event = parseSignedDispatchEvent({ ...payload, provenance })
      await this.messageQueue.appendSignedDispatchEvent(event, async () => this.assertDispatchAdmission(input.capability, author, caller.run, [source.envelope, reply.envelope], true))
      this.publisher.publish({ type: 'dispatch-changed', sourceMessageId: input.sourceMessageId, ownerAgentSessionId: source.provenance.source.agentSessionId,
        workerAgentSessionId: source.provenance.target.agentSessionId, threadId: source.envelope.threadId,
        event: { kind: event.kind, replyMessageId: event.replyMessageId, at: event.at, authority: event }, evidence: { source: 'agentmux', observedAt: Date.now(), run: caller.run } })
    }
    return { kind: 'dispatch-event-submission', sourceMessageId: input.sourceMessageId, replyMessageId: input.replyMessageId, event, diskDurability: 'confirmed' }
  }

  async intakeFederatedDispatchEvent(value: AgentMuxSignedDispatchEvent): Promise<AgentMuxDispatchEventSubmission> {
    const event = parseSignedDispatchEvent(value), identity = await this.agentMessageAuthority()
    if (event.provenance.target.runtimeId !== identity.runtimeId) throw new AgentMuxError('This signed Dispatch fact belongs to another target Runtime.', 'MESSAGE_RECIPIENT_MISMATCH')
    const original = await this.messageQueue.readOriginalDispatchEvent(event.sourceMessageId, event.replyMessageId)
    if (!original?.authority) await this.requireCreationAuthority().verifyMessageProof(event.provenance)
    await this.messageQueue.appendSignedDispatchEvent(event, async () => {})
    if (original?.authority) return { kind: 'dispatch-event-submission', sourceMessageId: event.sourceMessageId, replyMessageId: event.replyMessageId, event, diskDurability: 'confirmed' }
    const source = await this.messageQueue.readByMessageId(event.sourceMessageId)
    this.publisher.publish({ type: 'dispatch-changed', sourceMessageId: event.sourceMessageId, ownerAgentSessionId: source!.envelope.senderSessionId!,
      workerAgentSessionId: source!.envelope.recipientSessionId!, threadId: source!.envelope.threadId,
      event: { kind: event.kind, replyMessageId: event.replyMessageId, at: event.at, authority: event }, evidence: { source: 'agentmux', observedAt: Date.now(), run: { runId: event.provenance.source.runId } } })
    return { kind: 'dispatch-event-submission', sourceMessageId: event.sourceMessageId, replyMessageId: event.replyMessageId, event, diskDurability: 'confirmed' }
  }

  async attestAgentCreation(input: { caller: { agentSessionId: string; capability: string }; target: { runtimeId: string; intentDigest: string } }) {
    const source = await this.currentStoredAgentSession(input.caller.agentSessionId)
    this.resolveMessageAuthor(input.caller.capability, input.caller.agentSessionId, source)
    return await this.requireCreationAuthority().attest({ agentSessionId: source.agentSessionId, runId: source.run.runId }, input.target)
  }

  async listTrustedCreationSources() { return await this.requireCreationAuthority().listTrusted() }

  async trustCreationSource(input: import('./agent-creation-admission.js').AgentMuxCreationTrustInput, principal?: { kind: 'user'; id: string }) {
    if (principal?.kind !== 'user' || !principal.id) throw new AgentMuxError('Source trust requires an authenticated user configuration action.', 'CONTROL_PERMISSION_DENIED')
    return await this.requireCreationAuthority().trust(input, principal)
  }

  async listHostExecutors(input?: { refresh?: boolean; executorId?: string }) {
    if (!this.hostExecutorOwner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    if (input?.refresh) await this.prepareExecutionEnvironment({ refresh: true })
    const inventory = await this.hostExecutorOwner.list(input)
    // Produced by the same target Core that handles createHostAgentWithDelivery.
    // A calling SDK never adds this contract to another Core's old result.
    return { ...inventory, executors: inventory.executors.map(executor => ({ ...executor,
      ...(input?.executorId === executor.executorId ? { creationContract: { ordinaryLaunch: 1 as const } } : {}) })) }
  }

  /** Probe one saved invocation on its executing Host without touching existing Sessions or Runs. */
  async probeHostExecutorAcp(target: import('./public-rpc-provider-catalog.js').ProviderProbeTarget,
    options: { signal?: AbortSignal; assertCurrent?(): void | Promise<void> } = {}):
    Promise<import('./agent-provider-acp-probe.js').AgentProviderAcpProbe & typeof target & { providerId: string }> {
    const owner = this.hostExecutorOwner
    if (!owner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    const assertTarget = async () => {
      options.signal?.throwIfAborted()
      const current = await owner.list({ executorId: target.executorId })
      if (current.runtimeId !== target.runtimeId) throw new AgentMuxError('The original execution Host changed. Refresh its Executor inventory.', 'EXECUTOR_HOST_CHANGED')
      if (current.executors[0]?.configRevision !== target.configRevision) throw new AgentMuxError(
        'The selected Host Executor configuration changed. Refresh its inventory and retry the probe.', 'EXECUTOR_CONFIGURATION_CHANGED')
    }
    await assertTarget()
    if (!isAbsolute(target.workspacePath) || !(await stat(target.workspacePath).catch(() => null))?.isDirectory()) {
      throw new AgentMuxError('Choose an existing absolute workspace directory on the original Host.', 'ACP_PROBE_WORKSPACE_UNAVAILABLE')
    }
    await this.prepareExecutionEnvironment({ refresh: true })
    const { config, descriptor } = await owner.resolve(target.executorId)
    if (descriptor.configRevision !== target.configRevision) throw new AgentMuxError(
      'The selected Host Executor configuration changed. Refresh its inventory and retry the probe.', 'EXECUTOR_CONFIGURATION_CHANGED')
    const provider = this.providers.get(config.providerId)
    await options.assertCurrent?.()
    options.signal?.throwIfAborted()
    const result = provider.probeAcp ? await provider.probeAcp({ command: config.command, args: config.args,
      env: config.env, workspacePath: target.workspacePath, ...(options.signal ? { signal: options.signal } : {}) })
      : { handshake: null, service: { state: 'unsupported', stage: 'provider' } } as const
    await assertTarget()
    return { ...result, ...target, providerId: provider.id }
  }

  /** Diagnose or explicitly update the selected executing Host's saved configuration. */
  async maintainHostExecutorHooks(input: AgentHostExecutorHookTarget, update = false): Promise<AgentHostExecutorHookResult> {
    const owner = this.hostExecutorOwner
    if (!owner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    await this.assertHookWorkspace(input.workspacePath)
    await this.prepareExecutionEnvironment({ refresh: true })
    const assertRevision = (revision: string | undefined) => {
      if (revision !== input.configRevision) throw new AgentMuxError('The selected Host Executor configuration changed. Refresh it before checking or updating its Hook.', 'EXECUTOR_CONFIGURATION_CHANGED')
    }
    const assertTarget = async () => {
      const current = await owner.list({ executorId: input.executorId })
      if (current.runtimeId !== input.runtimeId) throw new AgentMuxError('The original execution Host changed. Refresh the Host inventory.', 'EXECUTOR_HOST_CHANGED')
      assertRevision(current.executors[0]?.configRevision)
    }
    await assertTarget()
    const { config, descriptor } = await owner.resolve(input.executorId)
    assertRevision(descriptor.configRevision)
    const target = { runtimeId: input.runtimeId, executorId: input.executorId, configRevision: input.configRevision,
      ...(input.workspacePath === undefined ? {} : { workspacePath: input.workspacePath }) }
    const options = { ...(input.workspacePath === undefined ? {} : { workspacePath: input.workspacePath }), env: config.env, command: config.command, args: config.args }
    const provider = this.providers.get(config.providerId)
    const strategy = provider.catalog.hookStrategy
    const canUpdate = strategy.kind === 'native' && strategy.installation === 'explicit-managed'
    const write = update ? await this.writeManagedHook(async () => {
      const plan = canUpdate ? this.managedHookPlan(provider, options) : null
      return plan ? await owner.withCurrentConfiguration(target.executorId, target.configRevision, () => this.hookInstaller.ensure(plan)) : undefined
    }) : { status: 'not-requested' } as const
    const { workspacePath: _workspace, ...inspection } = await this.inspectManagedHooks(config.providerId, options)
    if (!update) await assertTarget()
    const health = managedHookHealth(inspection, strategy.kind !== 'native' || strategy.installation === 'unmanaged')
    return { ...target, inspection, health,
      canUpdate: canUpdate && !['HOOK_PLAN_CONTEXT_UNAVAILABLE', 'HOOK_WORKSPACE_REQUIRED'].includes(inspection.code), update: write }
  }

  /** Group Provider-owned configuration before reading any Hook targets. No CLI is probed. */
  async listHostProviderHooks(input: AgentHostProviderHookListInput): Promise<AgentHostProviderHookList> {
    const owner = this.hostExecutorOwner
    if (!owner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    await this.assertHookWorkspace(input.workspacePath)
    await this.prepareExecutionEnvironment({ refresh: true })
    return await owner.withExecutionConfigurations(input.providerId, async ({ runtimeId, executors }) => {
      const groups = this.hostProviderHookScopes(executors, input.workspacePath)
      const scopes: AgentHostProviderHookScope[] = []
      for (const group of groups) scopes.push(await this.inspectHostProviderHookScope(group))
      return { runtimeId, scopes, ...(input.workspacePath === undefined ? {} : { workspacePath: input.workspacePath }) }
    })
  }

  /** Re-resolve one native destination and its declaration before a read or write. */
  async maintainHostProviderHooks(input: AgentHostProviderHookTarget, update = false): Promise<AgentHostProviderHookResult> {
    const owner = this.hostExecutorOwner
    if (!owner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    await this.assertHookWorkspace(input.workspacePath)
    await this.prepareExecutionEnvironment({ refresh: true })
    const { group, write } = await owner.withExecutionConfigurations(input.providerId, async ({ runtimeId, executors }) => {
      if (runtimeId !== input.runtimeId) throw new AgentMuxError('The original execution Host changed. Refresh its Provider Hooks.', 'HOOK_SCOPE_HOST_CHANGED')
      const group = this.hostProviderHookScopes(executors, input.workspacePath).find(candidate => candidate.scopeId === input.scopeId)
      if (!group?.plan || group.scopeRevision !== input.scopeRevision) {
        throw new AgentMuxError('The selected native Hook scope changed. Refresh its Provider Hooks before inspecting or updating it.', 'HOOK_SCOPE_CHANGED')
      }
      const plan = group.plan
      const write = update ? await this.writeManagedHook(() => this.hookInstaller.ensure(plan)) : { status: 'not-requested' } as const
      return { group, write }
    }, update)
    return { runtimeId: input.runtimeId, scope: await this.inspectHostProviderHookScope(group, write),
      ...(input.workspacePath === undefined ? {} : { workspacePath: input.workspacePath }) }
  }

  private async assertHookWorkspace(workspacePath?: string): Promise<void> {
    if (workspacePath === undefined) return
    if (!isAbsolute(workspacePath)) throw new AgentMuxError('Choose an absolute workspace path on the original Host.', 'INVALID_CONTROL_REQUEST')
    if (!(await stat(workspacePath).catch(() => null))?.isDirectory()) {
      throw new AgentMuxError('The selected workspace could not be read as a directory on the original Host.', 'HOOK_WORKSPACE_UNCONFIRMED')
    }
  }

  private hostProviderHookScopes(executors: readonly { executorId: string; config: AgentExecutorConfig; configRevision: string }[], workspacePath?: string) {
    return groupProviderHookScopes(executors, ({ executorId, config, configRevision }) => {
      const { providerId, label, env } = config
      const executor = { executorId, label, configRevision, canInspectLoading: false }
      try {
        const provider = this.providers.get(providerId)
        const strategy = provider.catalog.hookStrategy
        if (strategy.kind !== 'native' || strategy.installation === 'unmanaged') {
          return { providerId, executor, kind: 'unmanaged', observation: unsupportedManagedHook(providerId, strategy) }
        }
        executor.canInspectLoading = provider.inspectHookActivation !== undefined
        if (strategy.installation === 'launch-carried' || provider.hook.launchCarried) {
          return { providerId, executor, kind: 'launch-carried', observation: managedHookObservation(providerId, 'partial', 'HOOK_NATIVE_LOADING_UNCONFIRMED',
            'Inspect native Hook loading for an exact Executor and execution workspace.') }
        }
        const plan = this.managedHookPlan(provider, { env, ...(workspacePath === undefined ? {} : { workspacePath }) })
        if (plan) return { providerId, executor, kind: 'configuration', plan }
        return { providerId, executor, kind: 'unresolved', observation: managedHookObservation(providerId, 'skipped', 'HOOK_PLAN_CONTEXT_UNAVAILABLE',
          'Provide the existing native binding context or a managed Hook plan; inspection does not create a binding.') }
      } catch (error) {
        return { providerId, executor, kind: 'unresolved', observation: managedHookInspectionFailure(providerId, error) }
      }
    })
  }

  private async inspectHostProviderHookScope({ plan, observation, ...scope }: ReturnType<typeof groupProviderHookScopes>[number],
    update: AgentHostProviderHookScope['update'] = { status: 'not-requested' }): Promise<AgentHostProviderHookScope> {
    const inspection = plan ? await this.hookInstaller.inspect(plan) : observation!
    return { ...scope, inspection, health: managedHookHealth(inspection, scope.kind === 'unmanaged'), canUpdate: plan !== undefined, update }
  }

  private async writeManagedHook(write: () => Promise<import('./managed-hook-installer.js').AgentManagedHookInstallReceipt | null | undefined>): Promise<AgentHostExecutorHookResult['update']> {
    try {
      const receipt = await write()
      return receipt ? { status: 'updated', receiptId: receipt.id } : { status: receipt === null ? 'unchanged' : 'not-applicable' }
    } catch (error) {
      return error instanceof AgentMuxError && error.code === 'HOOK_WORKSPACE_REQUIRED'
        ? { status: 'not-applicable' }
        : { status: 'unconfirmed', code: error instanceof AgentMuxError ? error.code : 'HOOK_INSTALL_FAILED' }
    }
  }

  /** A local Core owns no outgoing remote Runtime RPC carrier. */
  remoteTransportObservation(): import('./remote-transport-observation.js').RemoteTransportObservation | null { return null }

  /** Read this Core process's OS user home without preparing Native or Sessions. */
  async hostEnvironment(): Promise<AgentMuxHostEnvironment>
  async hostEnvironment(selector: AgentMuxHostEnvironmentSelector): Promise<AgentMuxSelectedHostEnvironment>
  async hostEnvironment(selector?: AgentMuxHostEnvironmentSelector): Promise<AgentMuxHostEnvironment | AgentMuxSelectedHostEnvironment> {
    if (selector === undefined) {
      try { return parseHostEnvironment({ homeDirectory: homedir() }) }
      catch { throw new AgentMuxError('The original Host could not read its home directory. Existing work is retained; retry this Host read.', 'HOST_ENVIRONMENT_UNAVAILABLE') }
    }
    const selected = parseHostEnvironmentSelector(selector)
    if (!(this.store instanceof AgentMuxFileAgentSessionStore) || !this.creationAuthority) {
      throw new AgentMuxError('This Core cannot prove its file-backed Agent workspace namespace and semantic Runtime.', 'CONTROL_UNAVAILABLE')
    }
    let home: AgentMuxHostEnvironment
    try { home = parseHostEnvironment({ homeDirectory: homedir() }) }
    catch { throw new AgentMuxError('The original Host could not read its home directory. Existing work is retained; retry this Host read.', 'HOST_ENVIRONMENT_UNAVAILABLE') }
    const location = this.agentWorkspaceDirectory().locate(selected.agentSessionId)
    return parseSelectedHostEnvironment({ ...home, agentWorkspace: location.agentWorkspace }, selected, this.creationAuthority!.runtimeId)
  }

  /** The original target Executor owns its Provider and environment; no secrets leave this owner. */
  async listHostNativeAgentSessions(input: { executorId: string; workspacePath?: string }): Promise<AgentNativeSessionCatalog> {
    if (!this.hostExecutorOwner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    const { config } = await this.hostExecutorOwner.resolve(input.executorId)
    return await this.listNativeAgentSessions({ providerId: config.providerId, env: config.env,
      ...(input.workspacePath === undefined ? {} : { workspacePath: input.workspacePath }) })
  }

  /** The executing Host supplies private Executor configuration; no Session or Runtime connection is required. */
  async readHostNativeAgentHistory(input: Pick<AgentNativeHistoryReadOptions, 'source' | 'cursor' | 'limit' | 'signal'> &
    { executorId: string }): Promise<AgentProviderSessionHistoryPage> {
    if (!this.hostExecutorOwner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    const { config } = await this.hostExecutorOwner.resolve(input.executorId)
    const source = parseAgentNativeResumeSource(input.source)
    if (config.providerId !== source.nativeHandle.providerId) throw new AgentMuxError(
      'The selected native conversation belongs to another Executor Provider.', 'INVALID_AGENT_NATIVE_RESUME_SOURCE')
    return await this.readNativeAgentHistory({ ...input, source, commandOverride: config.command, args: config.args, env: config.env })
  }

  async readHostNativeAgentHistoryResource(input: Omit<AgentNativeHistoryResourceReadOptions, 'commandOverride' | 'args' | 'env'> &
    { executorId: string }): Promise<AgentProviderSessionHistoryResourceReadResult> {
    if (!this.hostExecutorOwner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    const { config } = await this.hostExecutorOwner.resolve(input.executorId)
    const nativeSource = parseAgentNativeResumeSource(input.nativeSource)
    if (config.providerId !== nativeSource.nativeHandle.providerId) throw new AgentMuxError(
      'The recorded resource belongs to another Executor Provider.', 'INVALID_AGENT_NATIVE_RESUME_SOURCE')
    const { executorId: _executorId, ...request } = input
    return await this.readNativeAgentHistoryResource({ ...request, nativeSource, commandOverride: config.command, args: config.args, env: config.env })
  }

  /** Cold explicit Files mutation scope; the producer owner releases only after native quiescence. */
  retainExecutionDirectoryMutation(isRelated: (cwd: string) => Promise<boolean>): {
    assertUnreferenced(): Promise<void>; release(): void
    spawnFileProducer: NonNullable<AgentMuxClientOptions['spawnFiniteFileProducer']>
  } {
    const token = Symbol()
    this.executionDirectoryMutations.set(token, isRelated)
    // Freeze pre-scope admissions before any await: they can finish and leave
    // memory while later metadata/catalog reads are still in progress.
    const admitted = [
      ...[...this.activeCreations.values()].map(creation => creation.input.workspacePath),
      ...this.activeExecutionDirectories.values()
    ]
    return {
      assertUnreferenced: async () => {
        if (!this.store.retainedExecutionDirectories) throw new AgentMuxError('The original execution directory reference owner is unavailable. Existing work remains available.', 'EXECUTION_DIRECTORY_REFERENCES_UNCONFIRMED')
        const paths = new Set([...admitted, ...await this.store.retainedExecutionDirectories('local')])
        for (const cwd of await this.executionHelperStore().retainedExecutionDirectories()) paths.add(cwd)
        for (const cwd of await this.terminalRecoveryOwner().retainedExecutionDirectories(isRelated)) paths.add(cwd)
        const services = await this.retainedServiceExecutionDirectories?.() ?? []
        for (const service of services) if (await isRelated(service.workspacePath)) {
          if (!service.runtimeId || service.runtimeId !== (await this.terminalCreationRuntimeIdentity()).runtimeId) throw new AgentMuxError('The original service execution Runtime reference is unconfirmed.', 'EXECUTION_DIRECTORY_REFERENCES_UNCONFIRMED')
          paths.add(service.workspacePath)
        }
        this.requireConnected()
        const identity = this.kernel.identity().daemonInstanceId
        let after: string | null = null
        do {
          const page = await this.kernel.listPage(after, 1000)
          for (const run of page.runs) {
            if (typeof run.workspacePath !== 'string' || !run.workspacePath) throw new AgentMuxError('An original Run execution directory is unobserved.', 'EXECUTION_DIRECTORY_REFERENCES_UNCONFIRMED')
            paths.add(run.workspacePath)
          }
          after = page.nextCursor
        } while (after !== null)
        if (this.kernel.identity().daemonInstanceId !== identity) throw new AgentMuxError('The original Runtime changed while reading directory references.', 'EXECUTION_DIRECTORY_REFERENCES_UNCONFIRMED')
        // This snapshot is after scope publication; new dispatches must consume that same scope.
        for (const creation of this.activeCreations.values()) paths.add(creation.input.workspacePath)
        for (const cwd of this.activeExecutionDirectories.values()) paths.add(cwd)
        const queue = [...paths]
        await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
          while (queue.length) if (await isRelated(queue.pop()!)) throw new AgentMuxError('The original directory is retained by an execution or recovery reference. Existing work remains available.', 'EXECUTION_DIRECTORY_REFERENCED')
        }))
      },
      spawnFileProducer: spawn => {
        if (!this.executionDirectoryMutations.has(token) || !this.spawnFiniteFileProducer) throw new AgentMuxError('The original finite Files producer admission is unavailable. No helper was spawned.', 'FILE_PRODUCER_ADMISSION_UNAVAILABLE')
        return this.spawnFiniteFileProducer(spawn)
      },
      release: () => { this.executionDirectoryMutations.delete(token) }
    }
  }

  private async assertExecutionDirectoryCreationAllowed(cwd: string): Promise<void> {
    for (const isRelated of [...this.executionDirectoryMutations.values()]) if (await isRelated(cwd)) throw new AgentMuxError('The requested execution directory has an in-flight file mutation. This new launch was not dispatched; inspect the original mutation before deciding another launch.', 'EXECUTION_DIRECTORY_MUTATION_IN_PROGRESS')
  }

  private async retainExecutionDirectoryIntent<T>(cwd: string, work: () => Promise<T>): Promise<T> {
    const key = Symbol(); this.activeExecutionDirectories.set(key, cwd)
    try { return await work() } finally { this.activeExecutionDirectories.delete(key) }
  }
  async withExecutionDirectoryAdmission<T>(cwd: string, work: () => Promise<T>): Promise<T> {
    return this.retainExecutionDirectoryIntent(cwd, async () => { await this.assertExecutionDirectoryCreationAllowed(cwd); return await work() })
  }

  async configureHostExecutor(input: AgentMuxHostExecutorConfigureInput) {
    if (!this.hostExecutorOwner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    return await this.hostExecutorOwner.configure(input)
  }

  async removeHostExecutor(input: AgentMuxHostExecutorRemoveInput) {
    if (!this.hostExecutorOwner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    const request = { executorId: input.executorId, expectedRegistrationRevision: input.expectedRegistrationRevision }
    return await this.hostExecutorOwner.remove(request, async () => {
      if (!this.store.hostExecutorReferenced) throw new AgentMuxError('The original Session owner cannot confirm retained Executor references. Keep the registration and restore that owner before this removal.', 'EXECUTOR_REFERENCES_UNCONFIRMED')
      if (await this.store.hostExecutorReferenced('local', request.executorId)) throw new AgentMuxError('A retained Session, history or prepared creation still depends on this Executor. Its registration and original recovery remain available.', 'EXECUTOR_REFERENCED')
    })
  }

  async createHostAgentWithDelivery(input: AgentMuxHostAgentCreateInput) {
    if ('takeover' in input) throw new AgentMuxError('Takeover provenance is read only from its original spatial admission.', 'INVALID_CONTROL_REQUEST')
    return await this.createConfiguredHostAgentWithDelivery(input)
  }

  /** In-process original spatial-owner composition. This method is not a Hosted/RPC operation.
   * It reads provenance from the admitted C rather than accepting a caller-authored fact. */
  async createSpatialHostAgentWithDelivery(input: AgentMuxHostAgentCreateInput, spatial: import('./spatial-state.js').AgentMuxSpatialStateStore,
    caller?: NonNullable<AgentMuxAgentCreateInput['creationCaller']>) {
    if ('takeover' in input) throw new AgentMuxError('Takeover provenance cannot be supplied as creation JSON.', 'INVALID_CONTROL_REQUEST')
    if (caller && (typeof caller.agentSessionId !== 'string' || typeof caller.capability !== 'string')) throw new AgentMuxError('A local Takeover requires its original authenticated caller.', 'INVALID_CONTROL_REQUEST')
    const { spatialAgentOpenRecord } = await import('./spatial-agent-open-contract.js')
    const state = await spatial.read(), original = state && input.createOperationId ? spatialAgentOpenRecord(state.graph, input.createOperationId) : null
    const identity = await this.agentCreationAuthority()
    if (!original?.takeover || original.agentSessionId !== input.agentSessionId || original.executorId !== input.executorId ||
      original.execution.hostId !== 'local' || original.execution.runtimeId !== identity.runtimeId || original.execution.workspacePath !== input.workspacePath || input.executorRevision !== original.execution.executorRevision ||
      !original.takeoverContent || input.prompt !== original.takeoverContent.prompt || !isDeepStrictEqual(parseAgentOpenLaunchFields(input), parseAgentOpenLaunchFields(original.takeoverContent)) || input.nativeResumeSource !== undefined ||
      typeof original.takeoverSourceAgentMuxNote !== 'string' || input.sourceAgentMuxNote !== original.takeoverSourceAgentMuxNote || !isDeepStrictEqual(input.optionalContext, original.takeoverOptionalContext) ||
      input.agentMuxTask !== undefined || input.toolExecution !== undefined || input.initialMessageAdmission !== undefined || input.threadId !== undefined ||
      original.takeover.destination.owner.runtimeId !== identity.runtimeId || !isDeepStrictEqual(input.spatialIntent, { tabId: original.address.tabId, regionId: original.address.regionId, executionWorkspaceId: original.execution.workspaceId }))
      throw new AgentMuxError('The original Core Takeover admission and creation target are unconfirmed.', 'AGENT_TAKEOVER_ADMISSION_UNCONFIRMED')
    return await this.createConfiguredHostAgentWithDelivery({ ...input, takeover: original.takeover }, caller)
  }

  /** Same-Core caller credentials never enter the Hosted or JSON-RPC SDK surface. */
  async createLocalHostAgentWithDelivery(input: AgentMuxHostAgentCreateInput, caller: NonNullable<AgentMuxAgentCreateInput['creationCaller']>) {
    if ('takeover' in input) throw new AgentMuxError('Takeover provenance is read only from its original spatial admission.', 'INVALID_CONTROL_REQUEST')
    if (!caller || typeof caller.agentSessionId !== 'string' || typeof caller.capability !== 'string' || input.initialMessageAdmission !== undefined) throw new AgentMuxError(
      'A local target-owned creation requires its original local caller, without a foreign signed admission.', 'INVALID_CONTROL_REQUEST')
    return await this.createConfiguredHostAgentWithDelivery(input, structuredClone(caller))
  }

  private async createConfiguredHostAgentWithDelivery(input: AgentMuxHostAgentCreateInput & TakeoverCreationContribution, caller?: NonNullable<AgentMuxAgentCreateInput['creationCaller']>) {
    if (!this.hostExecutorOwner) throw new AgentMuxError('Target Host Executor registry is unavailable.', 'CONTROL_UNAVAILABLE')
    // Freeze the whole original intent before registry admission can await another turn.
    input = structuredClone(input)
    if (input?.takeover !== undefined) input = { ...input, takeover: parseAgentTakeoverProvenance(input.takeover) }
    if (input?.spatialIntent !== undefined) input = { ...input, spatialIntent: parseAgentCreationSpatialIntent(input.spatialIntent) }
    const allowed = ['toolExecution', 'agentSessionId', 'createOperationId', 'executorId', 'executorRevision', 'workspacePath', 'prompt', 'inputEpoch', 'inputRuntimeId',
      'agentMuxNote', 'sourceAgentMuxNote', 'agentMuxTask', 'optionalContext', 'launchOptions', 'cols', 'rows', 'initialMessageAdmission', 'threadId', 'nativeResumeSource', 'spatialIntent', 'takeover']
    if (!input || Object.keys(input).some(key => !allowed.includes(key)) || !input.agentSessionId || !input.createOperationId || !input.executorRevision ||
      input.agentMuxTask !== undefined && typeof input.agentMuxTask !== 'string' ||
      input.sourceAgentMuxNote !== undefined && typeof input.sourceAgentMuxNote !== 'string') {
      throw new AgentMuxError('Target creation requires exact Session, operation and Executor revision, without command overrides.', 'INVALID_CONTROL_REQUEST')
    }
    let admitted: AgentCreationAdmission | undefined
    let resolved: AgentMuxAgentCreateInput | undefined
    const localInput: LocalHostAgentCreateInput | undefined = caller ? { ...input, creationCaller: caller,
      ...(input.prompt?.trim() ? { initialMessage: { callerAgentSessionId: caller.agentSessionId, capability: caller.capability } } : {}) } : undefined
    return await this.runAgentCreation(caller ? 'local-host' : 'host', localInput ?? input, async (request, execution) => {
      const input = request as AgentMuxHostAgentCreateInput & TakeoverCreationContribution
      const { preparation } = execution
      const sources = caller ? await this.readCreationCallers(request as LocalHostAgentCreateInput, execution) : undefined
      const intentDigest = sources ? creationIntentDigest(request as LocalHostAgentCreateInput, input.agentSessionId!, input.executorId, input.createOperationId!, sources.initialAuthor, sources.creator) : hostAgentCreationIntent(input)
      const authority = this.requireCreationAuthority()
      if (!admitted) {
        const identity = await preparation(() => authority.identity())
        const origin = input.initialMessageAdmission ? await preparation(() => authority.verify(input.initialMessageAdmission!, { runtimeId: identity.runtimeId, intentDigest })) : undefined
        admitted = { intentDigest, executorRevision: input.executorRevision, ...(origin ? { origin } : {}), ...(input.threadId ? { threadId: input.threadId } : {}) }
        execution.assertHostCurrent = async () => {
          const current = await preparation(() => authority.identity())
          if (!isDeepStrictEqual(current, identity)) throw new AgentMuxError('The original target creation authority changed.', 'AGENT_CREATION_TARGET_MISMATCH')
          const verified = input.initialMessageAdmission ? await preparation(() => authority.verify(input.initialMessageAdmission!, { runtimeId: identity.runtimeId, intentDigest })) : undefined
          if (!isDeepStrictEqual(verified, origin)) throw new AgentMuxError('The original creation admission changed.', 'AGENT_CREATION_ADMISSION_INVALID')
          const { config, descriptor } = await preparation(() => this.hostExecutorOwner!.readConfiguration(input.executorId))
          if (descriptor.configRevision !== input.executorRevision || resolved &&
            !isDeepStrictEqual({ providerId: config.providerId, injectAgentMuxGuide: config.injectAgentMuxGuide, args: config.args, env: config.env, commandOverride: config.command },
              { providerId: resolved.providerId, injectAgentMuxGuide: resolved.injectAgentMuxGuide, args: resolved.args, env: resolved.env, commandOverride: resolved.commandOverride })) {
            throw new AgentMuxError('Target Executor configuration changed. Refresh its inventory before a new operation.', 'EXECUTOR_REVISION_CONFLICT')
          }
        }
      }
      const origin = admitted.origin
      // Resolve an existing intent before reading a possibly changed Executor configuration. Never
      // restart or re-input an operation whose original delivery is unknown.
      const existing = await preparation(() => this.readCreationSession(input.agentSessionId!, input.createOperationId))
      if (existing?.kind === 'retired-agent') throw new AgentMuxError(
        'The original creation belongs to a retired Agent. Inspect that operation; only an explicit reopen or a new creation intent can continue work.',
        'AGENT_CREATION_RETIRED', undefined, { disposition: 'not_applied', confirmedInputBytes: null })
      if (existing) {
        if (existing.creation?.createOperationId !== input.createOperationId || existing.creation!.intentDigest !== intentDigest ||
          JSON.stringify(existing.creation!.initialMessageOrigin) !== JSON.stringify(origin)) {
          throw new AgentMuxError('This operation belongs to another creation intent.', 'AGENT_CREATION_OPERATION_CONFLICT')
        }
        return { session: existing, creation: existing.creation!, promptConfirmed: creationPromptConfirmed(existing.creation!) }
      }
      const pending = await preparation(() => this.registry.claimCreate(input.agentSessionId!, agentLifecycleOperationIdentity('create', input.agentSessionId!, input.createOperationId!), intentDigest))
      if (pending) {
        const session = await this.completePreparedCreate(pending, await this.inspectPreparedCreation(pending))
        return { session: this.projectSession(session), creation: session.creation!, promptConfirmed: creationPromptConfirmed(session.creation!) }
      }
      if (!resolved) {
        const { config, descriptor } = await preparation(() => this.hostExecutorOwner!.readConfiguration(input.executorId))
        if (descriptor.configRevision !== input.executorRevision) throw new AgentMuxError('Target Executor configuration changed. Refresh its inventory before a new operation.', 'EXECUTOR_REVISION_CONFLICT')
        resolved = {
          agentSessionId: input.agentSessionId!, createOperationId: input.createOperationId!,
          ...(input.toolExecution === undefined ? {} : { toolExecution: input.toolExecution }),
          ...(input.spatialIntent === undefined ? {} : { spatialIntent: input.spatialIntent }),
          ...(input.takeover === undefined ? {} : { takeover: input.takeover }),
          providerId: config.providerId, executorId: input.executorId, workspacePath: input.workspacePath,
          injectAgentMuxGuide: config.injectAgentMuxGuide, args: config.args, env: config.env, commandOverride: config.command,
          ...(config.terminalOnly ? { terminalOnly: true } : {}),
          ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
          ...(input.agentMuxNote === undefined ? {} : { agentMuxNote: input.agentMuxNote }),
          ...(input.sourceAgentMuxNote === undefined ? {} : { sourceAgentMuxNote: input.sourceAgentMuxNote }),
          ...(input.agentMuxTask === undefined ? {} : { agentMuxTask: input.agentMuxTask }),
          ...(input.optionalContext === undefined ? {} : { optionalContext: input.optionalContext }),
          ...(input.nativeResumeSource === undefined ? {} : { nativeResumeSource: input.nativeResumeSource }),
          ...(input.launchOptions === undefined ? {} : { launchOptions: input.launchOptions }),
          ...(input.cols === undefined ? {} : { cols: input.cols }), ...(input.rows === undefined ? {} : { rows: input.rows })
        }
      }
      if (sources) {
        const local = request as LocalHostAgentCreateInput
        resolved = { ...resolved!, creationCaller: local.creationCaller, ...(local.initialMessage ? { initialMessage: local.initialMessage } : {}) }
      }
      return await this.createAgentWithDeliveryAttempt(resolved!, admitted, execution)
    }, () => this.hostExecutorOwner!.retainLaunch(input.executorId))
  }

  readonly providers: AgentProviderRegistry
  private readonly recovery: AgentSessionRecoveryService
  private terminalRecoveryOwnerInstance: TerminalRecoveryOwner | undefined
  private readonly kernel: CtxmuxRunAdapter
  private readonly controlSocketPath: string
  private readonly registry: AgentMuxAgentSessionRegistry
  private readonly deliveryAttempts: DeliveryAttemptStore
  private readonly store: AgentMuxAgentSessionStore
  /** CID exists before the first asynchronous read; SID indexes this same owner. */
  private readonly activeCreations = new Map<string, ActiveAgentCreation>()
  /** Original creation admission only; physical checks remain with the Files owner. */
  private readonly executionDirectoryMutations = new Map<symbol, (cwd: string) => Promise<boolean>>()
  private readonly activeExecutionDirectories = new Map<symbol, string>()

  private readonly activeCreationSessions = new Map<string, ActiveAgentCreation>()
  /** Only concurrent Provider reads are shared; every caller projects its own Core ownership. */
  private readonly nativeSessionCatalogReads = new WeakMap<AgentProvider, Map<string, Promise<Omit<AgentNativeSessionCatalog, 'capabilities'>>>>()
  private readonly messageQueue: DurableAgentMuxMessageQueue
  /** Only the original live caller context; credentials are never journaled. */
  private readonly inputWaitingContexts = new Map<string, InputWaitingContext>()
  private readonly inputWaitingByRecipient = new Map<string, Set<string>>()
  private inputWaitingRestore: Promise<void> | undefined
  private inputWaitingRestored = false
  private inputWaitingRestoreAfter = 0
  private inputWaitingRestoreRetries = 0
  private inputWaitingRestoreRetry: ReturnType<typeof setTimeout> | undefined
  private readonly inputWaitingRecipients = new Map<string, { pending: Promise<void>; again: boolean }>()
  private readonly inputStartupReads = new Map<string, InputStartupRead>()
  private readonly inputConversationTails = new Map<string, Promise<import('./agent-input-conversation.js').AgentInputJournalCut>>()
  private readonly inputConversationRecovered = new Set<string>()
  private readonly inputConversationWrites = new Map<string, Promise<void>>()
  private inputWaitingDisposed = false
  private readonly inputWaitingUnsubscribe: () => void
  private readonly externalConversationAuthority: AgentExternalConversationAuthorityPort | undefined
  private readonly publisher = new AgentMuxClientEventPublisher()
  private messageReadUsed = false
  private messageEventReaders = 0
  private messageLegacyEventReaders = 0
  private readonly messageNotifications: AgentMuxMessageNotifications
  private readonly moteInputs: MoteInputOwner
  private readonly messageNotificationsUnsubscribe: () => void
  private messageObservationDisposed = false
  private messageObservation: ReturnType<typeof observeMessageJournal> | undefined
  private readonly acp: AgentMuxAcpBridge
  private readonly hookServer: AgentHookServer
  private readonly hookInstaller: AgentManagedHookInstaller
  private hookRuntimePreparation: Promise<ManagedHookRuntime> | undefined
  private hookRuntime?: ManagedHookRuntime
  private readonly ownedWorkspaceRoots: (workspacePath: string) => Promise<readonly string[]>
  private unsubscribeKernel: (() => void) | null = null
  private unsubscribeKernelErrors: (() => void) | null = null
  private unsubscribeConnectionLost: (() => void) | null = null
  private unsubscribeConnectionAvailable: (() => void) | null = null
  private reconnecting = false
  private reconnectGeneration = 0
  private reconnectController: AbortController | null = null
  private reconnectEndpoint: (CtxmuxEndpointObservation & { only: boolean }) | undefined
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private runtimeConnecting: Promise<void> | null = null
  private connecting: Promise<void> | null = null
  private connectRequest: Promise<void> | null = null
  private connectionEpoch = 0
  /** Only pre-dispatch preparation observations end with this Core connection. */
  private inputPreparationLifetime = new AbortController()
  private connected = false
  private connectionNeedsObservation = false
  private readonly sessionObservationRetries = new AgentSessionObservationRetries(
    target => this.currentSessionObservation(target),
    (target, kind, signal) => this.retrySessionObservation(target, kind, signal),
    target => {
      if (!this.currentSessionObservation(target) || this.connectionNeedsObservation || this.sessionObservationsUnconfirmed()) return
      this.publisher.publish({ type: 'connection-state', state: 'restored',
        observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
        evidence: { source: 'agentmux', observedAt: Date.now() } })
    })
  /**
   * 跨成功幸存的抖动账（见 ctxmux-reconnect-budget.ts）。刻意**不复用** `connectionEpoch`：
   * 那个只在调用方主动 `disconnect()` 时自增，半死 daemon 的反复抖动一次都不会碰它。
   * 也刻意不上 wire：它是本进程对这条连接健康度的观察，不是任何 Session 的持久事实。
   */
  private reconnectFlaps = 0
  /** 连接最近一次变健康的时刻（首次 connect 成功或 restored）。缓刑期满即清 {@link reconnectFlaps}。 */
  private connectionHealthySince = 0
  private readonly runPids = new Map<string, number | null>()
  // Only pending snapshot readers retain removals. No durable terminal registry or completed-Run set.
  private readonly pendingRunSnapshots = new Map<string | null, Set<Set<string>>>()
  private readonly hookBindings = new Map<string, AgentHookBinding>()
  private readonly hookRestorations = new Map<string, { source: string; epoch: number; pending: Promise<void> }>()
  private readonly hookIngressObservations = new Map<string, NonNullable<AgentMuxAgentSession['hookIngressObservation']> & {
    nativeTarget?: AgentNativeSessionHandle
  }>()
  /** One live observation per Session; never restored from a durable idle snapshot. */
  private readonly nativeCurrentActivities = new Map<string, {
    event: AgentNativeActivityEvent; runId: string; admissionId: string | undefined
    fact?: AgentCurrentActivity; invalidated?: boolean; conflicted?: boolean
  }>()
  private readonly pendingLifecycleBindings = new Map<string, AgentHookBinding>()
  private reopensDisposed = false
  private readonly agentInputLanes = new Map<string, AgentInputLane>()
  private readonly rawInputAdmissions = new Map<string, Promise<void>>()
  private readonly providerReads = new Set<AbortController>()
  private readonly providerReadSubjects = new WeakMap<AbortController, string>()
  private readonly conversationReadState = new ConversationReaderState()
  private readingDiagnosticSource: CoreReadingDiagnosticSource | undefined
  private readonly startupDiagnostics: CoreStartupDiagnosticJournal
  private originalReadingDiagnosticSource(): CoreReadingDiagnosticSource | undefined {
    try { return this.readingDiagnosticSource ??= new CoreReadingDiagnosticSource() } catch { return undefined }
  }
  /** Consumer-owned read-only resources; never occupy Provider page slots or Run lifecycle locks. */
  private readonly historyObservationControllers = new Map<string, Set<NativeHistoryObservationResource>>()
  private readonly historyObservationPool = new SessionHistoryObservationPool()
  private providerReadsDisposed = false
  private readonly contextWindows = new Map<string, AgentContextWindowUsage>()
  private readonly nativeConfigurations = new Map<string, { run: AgentMuxRunRef; observedAt: number; snapshot: AgentConfigurationSnapshot; nativeSessionId?: string; acpBindingId?: string | undefined; actorId: string | undefined }>()
  private readonly nativeIdentityCaptures = new Map<string, { controller: AbortController; run: AgentMuxRunRef }>()
  private readonly nativeIdentityPending: Array<() => void> = []
  private nativeIdentityActive = 0
  // 「用户为这个 runId 发起过停止」这条**意图**事实的台账。与内核报的退出**结果**分居两处：控制面在
  // stop 路径写入意图，acceptKernelEvent 在退出事件里读它、合成 exitReason。一个 runId 只会退出一次，
  // 分类后即删，不留驻。裸集合足矣——意图是布尔（在场即「我们关的」），不需要携带别的。
  private readonly stopRequestedRuns = new Set<string>()
  private readonly agentStopFlights = new Map<string, {
    readers: number
    retired: boolean
    conditional: boolean
    admission: Promise<AgentStopAdmission>
    retirement?: Promise<AgentMuxAgentStopReceipt>
  }>()
  // 「这个 runId 的进程已经终结」这条**观察结果**的台账，与上面那条**意图**台账分居两处、语义不同：
  // 意图是我们想不想关，这条是内核报没报它已经没了。「这个 run 再不会有 hook 事件」的权威终点有**两条**
  // 到达路径，故写入点也是两处，各对应一条路径：
  // - 实时事件流：acceptKernelEvent 收到 exited 或 interrupted。它见过停止意图，知道得最多。
  // - daemon 的 list() 快照：backfillEndedRuns。事件流在掉线期间根本不存在（且整份台账随断连清空），
  //   离线期发生的终结只有这一条路能知道。它只补空缺、绝不覆盖实时那处的答案——理由见该方法的注释。
  //
  // 值是那一刻分类出的退出原因（非 exited 的终结不参与分类，记 undefined）。之所以要**存**它而不是
  // 事后重算：分类要读停止意图，而意图在同一处被 delete 掉了（一个 runId 只退出一次，读完即弃），
  // 事后无从重建；而 daemon 的 list() 只报 code/signal，永远不知道那次退出是不是我们主动关的。
  // 于是 live 事件路径与 snapshot 重投影路径共用这一份记录，两条路对「退出为什么」给出同一个答案。
  //
  // 为什么不复用 runPids 判活：那是 pid 缓存，有十三个写入点（list/attach/replay/resume/…），把生命
  // 周期语义压到它身上，任何一处缓存维护的改动都会静默改变「算不算已终结」。也不逐条 hook 去问
  // kernel.status：PreToolUse/PostToolUse 是高频路径，每条加一次 daemon 往返换不到任何新事实。
  //
  // 一个 runId 只终结一次且此后永不复活，所以这里不逐条删——删了就等于把「已终结」这个事实忘掉，
  // 迟到的 hook 又能复活它。整份随断连清空（连接重建后会重新 list 出真相），与 stopRequestedRuns 同处。
  //
  // `endedAt` 是 Core 第一次观察到这次终结的时刻：实时退出事件带来的 observedAt，或冷启动 list 时第一次
  // 看到它。ctxmux 的 RunInfo 不带转移时间，所以这是这条事实唯一稳定的时间；同一次终结投影多少次都是它。
  private readonly endedRuns = new Map<string, EndedRun>()

  // 每个 run 的 turn 收尾台账：turn 已收尾之后到达的工具事件不许再改语义状态（判据与理由见
  // hook-turn-phase.ts，那里记着「为什么不是比 observedAt」）。
  //
  // 与 endedRuns 分开而不是并进去：那份记的是**进程**已死（此后一条 hook 都不收），这份记的是**当轮**
  // 已收尾（事件照收、时间轴照落，只是不再据此推断「它正在干活」）。两个概念压到一份台账上，任何一侧
  // 的语义改动都会静默改掉另一侧。
  //
  // 与 endedRuns 同处清空（断连后重新 list 出真相）。也不逐条删：一个 runId 的收尾状态只由
  // user-prompt-submit 重新打开，删掉等于把「已收尾」忘掉，迟到的工具事件又能把它点亮。
  private readonly hookNativeWitnesses = new Map<string, { candidate: string; handle?: AgentNativeSessionHandle; childSessionIds?: readonly string[]; candidates?: readonly Extract<AgentNativeSessionHandle, { kind: 'provider' }>[]; reason?: string }>()
  private readonly hookTurnPhases = new Map<string, HookTurnPhase>()
  private readonly nativeStatusSettlements = new Set<Promise<void>>()
  private readonly nativeStatusWatches = new Map<string, {
    key: string; controller: AbortController; observer?: { dispose(): void }; pending: Promise<void>
    recordId?: string; sequence?: number; unconfirmed?: boolean; ingressRecordId?: string; ingressSequence?: number | undefined
  }>()
  private readonly nativeConfigurationWatches = new Map<string, {
    key: string; runId: string; controller: AbortController; observer?: { dispose(): void }; starting?: Promise<boolean>; sequence?: number; unsupported?: true
  }>()
  private readonly terminalFrontendWatches = new Map<string, TerminalFrontendWatch>()
  private readonly screenEvidence: AgentScreenEvidenceStore
  private readonly promptSubmission: AgentPromptSubmissionCoordinator

  /**
   * 投影一条 run，退出原因**只从这一处**取。
   *
   * 十一个调用点都走这里，而「从 `endedRuns` 台账取值」这句话只写一遍。反过来做——让每个调用点自带
   * 一个 `exitReason` 实参——就等于把同一次取值手抄十一遍：漏抄一处，那条路上的退出原因静默退化成
   * 缺席，而 `exitReason` 是可选字段，tsc 对缺席一言不发（本仓已知形状：多处手抄的常量只有 tsc 守，
   * 而这里连 tsc 都守不住）。
   *
   * `has` 与取值分开判：台账里 `undefined` 是**有记录但当时不可分类**（interrupted 那种终结），与
   * 「压根没这条记录」不是一回事。都投影成字段缺席，但前者是已知的答案，后者是还没退出——把两者
   * 混成一次 `get() ?? fallback` 就再也分不开。
   */
  private projectRun(run: CtxmuxAdapterRun, agentSession?: AgentMuxAgentSession): AgentMuxRun {
    return projectRunWith(this.endedRuns.get(run.runId), run, agentSession)
  }

  private readonly retainedServiceExecutionDirectories: AgentMuxClientOptions['retainedServiceExecutionDirectories']
  private readonly spawnFiniteFileProducer: AgentMuxClientOptions['spawnFiniteFileProducer']
  private readonly prepareExecutionEnvironment: NonNullable<AgentMuxClientOptions['prepareExecutionEnvironment']>

  constructor(options: AgentMuxClientOptions = {}) {
    this.spawnFiniteFileProducer = options.spawnFiniteFileProducer
    this.retainedServiceExecutionDirectories = options.retainedServiceExecutionDirectories
    this.inputResources = options.inputResources
    this.prepareExecutionEnvironment = options.prepareExecutionEnvironment ?? (async () => {})
    this.externalConversationAuthority = options.externalConversationAuthority
    this.hostExecutorOwner = options.hostExecutorOwner
    this.sessionExecutorConfiguration = options.sessionExecutorConfiguration
    this.creationAuthority = options.creationAuthority
    this.controlSocketPath = options.controlSocketPath ?? defaultAgentMuxControlSocketPath()
    if (!isAbsolute(this.controlSocketPath) || /[\0\r\n]/u.test(this.controlSocketPath)) {
      throw new AgentMuxError('Public owner socket must be an absolute local path.', 'INVALID_CONTROL_REQUEST')
    }
    this.providers = options.providers
      ? new AgentProviderRegistry(options.providers)
      : createDefaultAgentMuxPluginRegistry(options.plugins).providers
    this.store = options.store ?? new AgentMuxFileAgentSessionStore()
    const diagnosticInstance = mintObjectId()
    const diagnosticOwner = options.diagnosticOwner ?? { authority: { kind: 'core-startup-observer', id: diagnosticInstance, lifetime: 'instance' as const }, ownerInstanceId: diagnosticInstance }
    this.startupDiagnostics = new CoreStartupDiagnosticJournal(diagnosticOwner,
      diagnosticOwner.authority.lifetime === 'durable' && this.store instanceof AgentMuxFileAgentSessionStore
        ? join(dirname(this.store.path), 'startup-diagnostics') : undefined)
    this.deliveryAttempts = new DeliveryAttemptStore(join(this.store instanceof AgentMuxFileAgentSessionStore
      ? dirname(this.store.path) : defaultAgentMuxStateDirectory(), 'delivery-attempts'))
    // An implicit Session store is Runtime-local, not the durable message queue authority.
    const adoptedFileStore = this.store instanceof AgentMuxFileAgentSessionStore &&
      (options.store !== undefined || Boolean(process.env.AGENTMUX_AGENT_SESSION_STORE?.trim()))
      ? this.store.path : null
    this.messageQueue = new DurableAgentMuxMessageQueue(defaultAgentMuxMessageQueuePath(adoptedFileStore),
      (agentSessionId, runId, originalClaim) => this.assertNewAgentInputRun(agentSessionId, runId, originalClaim))
    bindAgentInputClaimStore(this.messageQueue, this.store)
    // Own the listener before any first save; initial admission also schedules a
    // check, so restoration cannot be lost between saving and subscription.
    this.inputWaitingUnsubscribe = this.publisher.onStatusEvent(event => {
      if (this.inputWaitingDisposed) return
      if (event.type === 'connection-state' && event.state === 'restored') {
        for (const recipient of this.inputStartupReads.keys()) this.clearInputStartupRead(recipient)
        void this.restoreInputWaiting()
        for (const [recipient, ids] of this.inputWaitingByRecipient) {
          let requested = false
          for (const id of ids) {
            const value = this.inputWaitingContexts.get(id)
            if (value && !value.storageRetry && (value.runtimeWake || value.sessionWake)) { value.requested = true; requested = true }
          }
          if (requested) void this.scheduleInputWaiting(recipient)
        }
      } else if (event.type === 'agent-session') {
        const session = event.session, ids = this.inputWaitingByRecipient.get(session.agentSessionId)
        if (!ids) return
        const target = this.inputWaitingTarget(session)
        const startupRead = this.inputStartupReads.get(session.agentSessionId)
        if (startupRead && startupRead.target !== target) this.clearInputStartupRead(session.agentSessionId)
        let requested = false
        for (const id of ids) {
          const value = this.inputWaitingContexts.get(id)
          if (value?.sessionWake && !value.storageRetry && value.observedTarget !== target) {
            value.observedTarget = target; value.requested = true; requested = true
          }
        }
        if (requested) void this.scheduleInputWaiting(session.agentSessionId)
      }
    })
    this.registry = new AgentMuxAgentSessionRegistry(this.store, (session, error) => {
      if (error) this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
        code: error.code,
        message: 'The original Session is readable, but its durable save is unconfirmed. The Agent and input are kept. Refresh this Session to retry the durable save.',
        evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
      else this.publishSession(session)
    }, (reservation,write)=>this.nativeCreationAdmission().locked(reservation.operationId,async()=>{
      if(await this.nativeCreationAdmission().hasRetirement(reservation.operationId)||await this.terminalRecoveryOwner().knownRetiredInitial(reservation.operationId)) {
        const old = this.store.agentCreationKeyRole ? await this.store.agentCreationKeyRole(reservation.operationId,reservation.agentSessionId)==='agent' :
          await (async()=>{
            const r=await this.store.readLifecycleReservation(reservation.agentSessionId)
            if(r && r.kind!=='stop' && r.operationId===reservation.operationId)return true
            const current=await this.store.readMetadata(reservation.agentSessionId)
            if(current&&agentSessionHasCreationKey(current,reservation.operationId))return true
            const retired=await this.store.readRetiredAgentSession(reservation.agentSessionId)
            return !!retired?.history&&agentSessionHasCreationKey({...retired.history,agentSessionId:retired.agentSessionId},reservation.operationId)
          })()
        if(!old) throw new AgentMuxError('This new Native key already has an original retirement admission. Existing Agent Runs and input are retained.','NATIVE_CREATION_KEY_RETIRED')
      }
      return await write()
    }))
    this.kernel = new CtxmuxRunAdapter()
    this.hookServer = new AgentHookServer(
      async (event, signal) => {
        await this.acceptHookEvent(event, signal)
        if (event.permissionCallback) {
          const session = this.registry.findByRun(runRef(event.runId)), pending = session?.pendingInteraction
          return { permissionCallbackAccepted: session?.agentSessionId === event.agentSessionId &&
            [pending?.request, ...(pending?.additionalRequests ?? [])].some(request =>
              request?.kind === 'permission' && request.permissionHook?.receiptId === event.receiptId) }
        }
        // Adoption follows the receipt owner. The decision itself runs outside this lane.
        if (event.turnEndCallback) return { turnEndCallbackAccepted: this.adoptTurnEndDecision(event) }
        // A native queue's report is recorded within this receipt's own owner work, so its acknowledgement means recorded.
        await this.acceptTurnEndAdmission(event)
      },
      undefined,
      {
        // An unreadable body loses exactly one observation and names no receipt; repeats share one record.
        requestRefused: refusal => {
          const session = this.registry.findByRun(runRef(refusal.runId ?? ''))
          if (!session || session.agentSessionId !== refusal.agentSessionId) return
          this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId, code: refusal.code,
            message: `A Native Hook observation was refused because its request ${refusal.code === 'HOOK_BODY_TOO_LARGE' ? 'exceeded the ingress size budget' : 'was not a readable envelope'}. The original Session, Run and terminal capability are kept. Refresh native Session observation to read its original source.`,
            evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
        },
        // One Run's delivery losses are one fact on its binding; publish the Session only when it changes.
        deliveryChanged: (agentSessionId, runId) => {
          const session = this.registry.findByRun(runRef(runId))
          if (session?.agentSessionId === agentSessionId) this.publishSession(session)
        }
      },
      (providerId, eventName) => {
        if (eventName === undefined) return undefined
        const hook = this.providers.get(providerId).hook
        return hook.permissionDecision?.eventName === eventName ? 'permission'
          : hook.turnEndDecision?.eventName === eventName ? 'turn-end' : undefined
      },
      (agentSessionId, runId, receiptId, decided, kind) => {
        if (kind !== 'permission') return
        void this.closePermissionHook(agentSessionId, runId, receiptId, decided).catch(() => {
          const session = this.registry.findByRun(runRef(runId))
          if (session) this.publishSession(session)
        })
      }
    )
    this.hookInstaller = options.hookInstaller
      ?? new AgentManagedHookInstaller(join(defaultCtxmuxStateDirectory(), 'hooks'))
    this.ownedWorkspaceRoots = options.ownedWorkspaceRoots ?? (async () => [])
    this.acp = new AgentMuxAcpBridge(
      {
        onEvent: async (agentSessionId, event, evidence, signal) => {
          signal.throwIfAborted()
          const session = this.registry.get(agentSessionId)
          if (!evidence.run || !sameRun(session.run, evidence.run)) throw new AgentMuxError('The original ACP Run is no longer current.', 'STALE_AGENT_SESSION')
          // As with Hooks, earlier native observations cannot revive an ended Run.
          if (this.endedRuns.has(session.run.runId)) return
          const observed = { ...evidence, run: { ...evidence.run } }
          if (event.type === 'context-window') {
            if (session.nativeActor?.actorId !== evidence.acpBindingId) return
            const previous = this.contextWindows.get(session.run.runId)
            if (previous && (previous.observedAt > observed.observedAt ||
                previous.usedTokens === event.context.usedTokens && previous.capacityTokens === event.context.capacityTokens)) return
            this.contextWindows.set(session.run.runId, { ...event.context, observedAt: observed.observedAt })
            this.publishSession(session)
            return
          }
          if (event.type === 'configuration') {
            if (session.nativeActor?.actorId !== evidence.acpBindingId) return
            const previous = this.nativeConfigurations.get(agentSessionId)
            if (previous && sameRun(previous.run, session.run) &&
                (previous.observedAt > observed.observedAt || previous.snapshot.revision === event.snapshot.revision)) return
            this.nativeConfigurations.set(agentSessionId, { run: session.run, observedAt: observed.observedAt, acpBindingId: evidence.acpBindingId, actorId: session.nativeActor?.actorId,
              snapshot: parseAgentConfigurationSnapshot(event.snapshot) })
            this.publishSession(session)
            return
          }
          const mutation = agentTimelineMutationFromAcpEvent(agentSessionId, event, observed,
            session.nativeActor?.actorId === observed.acpBindingId)
          if (mutation) {
            const result = await this.registry.updateWithTimeline(agentSessionId, evidence.run, current => ({ session: current, mutation }), signal)
            const history = result.timeline
            if (history) {
              if ('timelineFailure' in history) throw history.timelineFailure
              if (history.timeline.changed) this.publisher.publishTimeline(history.timeline, observed, session.hostId)
            }
          }
          if (event.type === 'status' && event.state !== 'unknown') {
            await this.persistSemanticStatus(agentSessionId, evidence.run, {
              state: event.state,
              source: 'acp',
              observedAt: observed.observedAt,
              ...(event.detail === undefined ? {} : { detail: event.detail })
            }, signal)
          }
          this.publisher.publishAcp(agentSessionId, event, observed)
        },
        onNativeHandle: async (agentSessionId, handle, evidence, signal) => {
          if (!evidence.run) throw new AgentMuxError('The ACP binding omitted its original Run.', 'INVALID_AGENT_INTERACTION')
          await this.updateNativeHandle(agentSessionId, handle, evidence.run, signal)
        },
        onInteraction: async (request, signal) => {
          const next = await this.persistPendingInteraction(request, signal)
          this.publisher.publishInteraction(request)
          this.publishSession(next)
        },
        onInteractionSettled: async (request) => {
          if (!request.evidence.run) throw new AgentMuxError('The original ACP request omitted its Run.', 'INVALID_AGENT_INTERACTION')
          const next = await this.clearPendingInteraction({ agentSessionId: request.agentSessionId, run: request.evidence.run }, request.id, request)
          this.publishSession(next)
        },
        onRetainedInteractionSettled: async (agentSessionId, requestId, evidence) => {
          if (evidence.source !== 'acp' || !evidence.run) return
          const session = this.registry.findByRun(evidence.run)
          const request = session?.pendingInteraction?.request
          if (!session || session.agentSessionId !== agentSessionId || request?.id !== requestId ||
              request.evidence.source !== 'acp' || request.evidence.acpBindingId !== evidence.acpBindingId ||
              request.evidence.acpSessionId !== evidence.acpSessionId) return
          this.publishSession(await this.clearPendingInteraction(session, requestId, request))
        },
        onError: (agentSessionId, error, evidence) => {
          this.publisher.publish({ type: 'agent-error', agentSessionId, code: 'ACP_OBSERVATION_UNCONFIRMED',
            message: `The original ACP observation or response is unconfirmed. Read this exact Agent Session again to retry publication of an unanswered request; inspect any original response before another decision. Its original identity and any operation are retained. ${error instanceof Error ? error.message : String(error)}`,
            evidence })
        }
      }
    )
    this.screenEvidence = new AgentScreenEvidenceStore({
      kernel: this.kernel,
      providers: this.providers
    })
    this.promptSubmission = new AgentPromptSubmissionCoordinator({
      store: this.store,
      inputJournalId: this.messageQueue.queueId,
      ...(this.inputResources ? { inputResources: this.inputResources } : {}),
      kernel: this.kernel,
      providers: this.providers,
      registry: this.registry,
      publisher: this.publisher,
      screenEvidence: this.screenEvidence,
      requireAgentSession: (agentSessionId) => this.requireAgentSession(agentSessionId),
      providerArgs: (session, run) => this.providerLaunch(session, run).args,
      providerCommand: (session, run) => this.providerLaunch(session, run).command,
      providerExecutionEnvironment: async session => (await this.sessionExecutorOptions<AgentSessionHistoryPageOptions>(this.requireAgentSession(session.agentSessionId), {}, session.agentSessionId)).env,
      providerNativeContext: (session, run) => this.providerNativeContext(session, run),
      assertUncontrolledInput: async key => {
        if (await this.messageQueue.inspectInput({ key })) throw new AgentMuxError(
          'The original controlled input requires its original journal gate and intent.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      },
      withUncontrolledInputClaim: (key, claim, notificationId) => this.messageQueue.withUncontrolledInputClaim(key, claim, async () => Boolean(await this.inspectAgentPromptSubmission(key)), notificationId),
      onInputAccepted: (key, at) => this.recordAcceptedInput(key, at),
      assertAgentRun: (session, run) => { this.assertAgentRun(session, run) },
      updateExactAgentSession: (agentSessionId, expectedRun, update, futureIntentId, author) =>
        this.updateExactAgentSession(agentSessionId, expectedRun, update, futureIntentId, author)
    })
    const owner = this
    this.recovery = new AgentSessionRecoveryService({
      sessions: { store: this.store, registry: this.registry, resolveRawAgentSession: (...args) => this.resolveRawAgentSession(...args), currentStoredAgentSession: (...args) => this.currentStoredAgentSession(...args), updateExactAgentSession: (...args) => this.updateExactAgentSession(...args), requireAgentSession: (...args) => this.requireAgentSession(...args), retainUnconfirmedLifecycle: (...args) => this.retainUnconfirmedLifecycle(...args) },
      runtime: {
        prepareExecutionEnvironment: () => this.prepareExecutionEnvironment(),
        kernel: this.kernel,
        directoryAdmission: (cwd, work) => this.withExecutionDirectoryAdmission(cwd, work),
        assertAgentRun: (...args) => this.assertAgentRun(...args),
        requireCurrentAgentRun: (...args) => this.requireCurrentAgentRun(...args),
        retireUncommittedRun: (...args) => this.retireUncommittedRun(...args),
        recordRunTransition: (previous, run) => {
          if (previous) this.runPids.delete(previous.runId)
          this.runPids.set(run.runId, run.pid)
        },
        requestStop: async operation => {
          this.stopRequestedRuns.add(operation.runId)
          await this.kernel.stop(operation)
        }
      },
      providers: { providers: this.providers, probeAgent: (...args) => this.probePreparedAgent(...args), providerLaunch: (...args) => this.providerLaunch(...args), providerNativeContext: (...args) => this.providerNativeContext(...args) },
      executors: { prepareToolExecutionLaunch: (...args) => this.prepareToolExecutionLaunch(...args), hostExecutorOwner: this.hostExecutorOwner, sessionExecutorConfiguration: this.sessionExecutorConfiguration,
        sessionExecutorOptions: (...args) => this.sessionExecutorOptions(...args) },
      hooks: {
        hookServer: this.hookServer,
        hasActiveBinding: runId => this.hookBindings.has(runId),
        activeBinding: runId => this.hookBindings.get(runId),
        pendingBinding: operationId => this.pendingLifecycleBindings.get(operationId),
        retainBinding: (operationId, binding) => { this.pendingLifecycleBindings.set(operationId, binding) },
        activateBinding: (runId, binding, operationId) => {
          this.activateHookBinding(runId, binding)
          if (operationId !== undefined) this.pendingLifecycleBindings.delete(operationId)
        },
        closeRunBinding: async (runId, binding = this.hookBindings.get(runId)) => {
          await binding?.close()
          if (this.hookBindings.get(runId) === binding) this.forgetHookBinding(runId)
        },
        releaseUnusedBinding: async (binding, operationId, retainPending) => {
          if (![...this.hookBindings.values()].includes(binding) &&
            !(retainPending && this.pendingLifecycleBindings.get(operationId) === binding)) await binding.close()
        },
        forgetPendingBinding: operationId => { this.pendingLifecycleBindings.delete(operationId) },
        ensureManagedHooks: (...args) => this.ensureManagedHooks(...args),
        prepareOwnedWorkspaceTrust: (...args) => this.prepareOwnedWorkspaceTrust(...args),
        requireHookIngressOwner: (...args) => this.requireHookIngressOwner(...args),
        settleHookRestore: (...args) => this.settleHookRestore(...args),
        observeHookRestoreFailure: (...args) => this.observeHookRestoreFailure(...args),
        agentEnvironment: (...args) => this.agentEnvironment(...args)
      },
      input: { prepareContinuityMessage: (...args) => this.prepareContinuityMessage(...args), claimContinuityMessage: (...args) => this.claimContinuityMessage(...args), settleContinuityMessage: (...args) => this.settleContinuityMessage(...args), continueInitialInput: (...args) => this.continueInitialInput(...args), inspectAgentPromptSubmission: (...args) => this.inspectAgentPromptSubmission(...args), submitAgentPrompt: (...args) => this.submitAgentPrompt(...args), deliverPostLaunchPrompt: (...args) => this.deliverPostLaunchPrompt(...args), recordAcceptedInput: (...args) => this.recordAcceptedInput(...args), recordPromptMessageAfterSideEffect: (...args) => this.recordPromptMessageAfterSideEffect(...args), readCapturedPromptProducer: (...args) => this.readCapturedPromptProducer(...args), resolveMessageAuthor: (...args) => this.resolveMessageAuthor(...args) },
      terminal: {
        ensureTerminalFrontendObservation: (...args) => this.ensureTerminalFrontendObservation(...args),
        readFrontendObservation: agentSessionId => this.terminalFrontendWatches.get(agentSessionId)?.frontend,
        ensureTerminalHandshakeOrDegrade: (...args) => this.ensureTerminalHandshakeOrDegrade(...args),
        screenEvidence: this.screenEvidence,
        queueNativeIdentityCapture: (...args) => this.queueNativeIdentityCapture(...args)
      },
      events: { publisher: this.publisher, publishSession: (...args) => this.publishSession(...args), publishCurrentRunState: (...args) => this.publishCurrentRunState(...args), projectSession: (...args) => this.projectSession(...args), projectRun: (...args) => this.projectRun(...args), publishExecutableCheckFailure: (...args) => this.publishExecutableCheckFailure(...args) },
      observations: { registerProviderRead: controller => {
        this.providerReads.add(controller)
        return () => { this.providerReads.delete(controller) }
      } },
      connection: { get connectionEpoch() { return owner.connectionEpoch }, requireConnected: (...args) => this.requireConnected(...args), assertConnectionEpoch: (...args) => this.assertConnectionEpoch(...args) }
    })
    this.messageNotifications = new AgentMuxMessageNotifications({ queue: this.messageQueue,
      connected: () => this.connected && this.kernel.isConnected(),
      read: id => this.readAutomaticInputOpportunity(id),
      submit: async notice => {
        try { await this.submitMessageNotification(notice) }
        finally { if (notice.moteObservation) await this.moteInputs.revisit(notice.moteObservation.id) }
      },
      inputAbsent: async key => !await this.inspectAgentPromptSubmission(key),
      answerTurnEnd: async (callback, output) => await this.hookServer.respondTurnEnd(callback.session.agentSessionId,
        callback.session.run.runId, callback.hookReceiptId, structuredClone(output) as Record<string, unknown>),
      abstainTurnEnd: callback => this.hookServer.abstainDecision(callback.session.agentSessionId, callback.session.run.runId, callback.hookReceiptId, 'turn-end'),
      unavailable: (agentSessionId, error, run) => this.publisher.publish({ type: 'agent-error',
        ...(agentSessionId ? { agentSessionId } : {}), code: 'A2A_NOTIFICATION_UNCONFIRMED',
        message: `Inbox notification is unconfirmed. Original messages and healthy manual input are retained; read the original MID or explicitly notify it. ${error instanceof Error ? error.message : String(error)}`,
        evidence: { source: 'agentmux', observedAt: Date.now(), ...(run ? { run } : {}) } })
    })
    this.moteInputs = new MoteInputOwner({queue:this.messageQueue,...(options.moteInputResolver ? {capture:options.moteInputResolver} : {}),
      readSource: origin => this.readMoteInputSource(origin),
      sourceExists: async origin => origin.kind === 'prompt'
        ? Boolean(await this.messageQueue.inspectInput({key:origin.key}) || await this.inspectAgentPromptSubmission(origin.key))
        : Boolean(await this.inspectAgentInteractionOperation({agentSessionId:origin.agentSessionId,operationId:origin.operationId})),
      checkpoint: async (agentSessionId,signal) => (await this.conversationCheckpoint({hostId:'local',agentSessionId},signal ? {signal} : {})).checkpoint,
      original: (input,signal) => this.readAgentConversation(input,{signal}),
      release: (input) => this.releaseConversationView(input),
      changes: (input,signal) => this.readConversationChanges(input,{signal}),
      watch: (agentSessionId,changed) => this.observeConversation({hostId:'local',agentSessionId},() => changed()),
      opportunity: id => this.readAutomaticInputOpportunity(id),
      submit: notice => this.submitMessageNotification(notice), inspectNotice: operationId => this.inspectMessageNotification({operationId}),
      issue: (agentSessionId,message) => this.publisher.publish({type:'agent-error',...(agentSessionId ? {agentSessionId} : {}),
        code:'MOTE_INPUT_OBSERVATION_UNCONFIRMED',message:`Mote coordination is unconfirmed. Original member input and healthy Agents remain available. Inspect the original Mote input observation. ${message}`,
        evidence:{source:'agentmux',observedAt:Date.now()}})})
    this.messageNotificationsUnsubscribe = this.publisher.onStatusEvent(event => {
      if (event.type === 'agent-session') { this.messageNotifications.changed(event.session.agentSessionId); this.moteInputs.changed(event.session.agentSessionId) }
      else if (event.type === 'agent-input' || event.type === 'agent-input-recorded') this.moteInputs.changed(event.type === 'agent-input' ? event.receipt.key.agentSessionId : event.agentSessionId)
      else if (event.type === 'connection-state' && event.state === 'restored') { void this.messageNotifications.restore(); void this.moteInputs.restore() }
    })
  }

  async connect(): Promise<void> {
    if (this.connectRequest) return await this.connectRequest
    const request = this.connectRequested()
    this.connectRequest = request
    try { await request }
    finally { if (this.connectRequest === request) this.connectRequest = null }
  }

  private async connectRequested(): Promise<void> {
    const recovering = this.reconnectController !== null
    const endpoint = this.reconnectEndpoint
    const observationNeeded = this.connectionNeedsObservation || !this.connected || !this.kernel.isConnected()
    this.cancelReconnect()
    const epoch = this.connectionEpoch
    const generation = this.reconnectGeneration
    try {
      // Explicit retry also reaches optional provenance observation on a healthy
      // Native connection; it does not restart Session or semantic recovery.
      if (this.connected && this.kernel.isConnected()) await this.kernel.connect()
      if (endpoint) {
        await this.kernel.connect({ refreshEndpointForRun: endpoint.runId })
        this.assertConnectionEpoch(epoch)
        if (endpoint.only) return
      }
      await this.connectOnce(epoch)
      this.assertConnectionEpoch(epoch)
      if (recovering) await this.finishReconnect(epoch, generation)
      else if (observationNeeded && !this.connectionNeedsObservation && !this.sessionObservationsUnconfirmed()) this.publisher.publish({ type: 'connection-state', state: 'restored',
        observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
        evidence: { source: 'run-process', observedAt: Date.now() } })
    } catch (error) {
      if (recovering && epoch === this.connectionEpoch && generation === this.reconnectGeneration) this.scheduleSlowReconnect(epoch, !endpoint?.only, endpoint)
      throw error
    }
  }

  private async connectOnce(epoch: number): Promise<void> {
    if (this.connecting) return await this.connecting
    if (this.connected && this.kernel.isConnected() && !this.connectionNeedsObservation) return
    if (!this.kernel.isConnected()) this.connected = false
    const attempt = this.open(epoch)
    this.connecting = attempt
    try { await attempt }
    finally { if (this.connecting === attempt) this.connecting = null }
  }

  /** Confirm the original Runtime transport without waiting for Session or semantic observation. */
  async connectRuntime(): Promise<void> {
    if (this.connected && this.kernel.isConnected()) return
    if (this.runtimeConnecting) return await this.runtimeConnecting
    const epoch = this.connectionEpoch
    const request = this.openRuntime(epoch)
    this.runtimeConnecting = request
    try { await request }
    finally { if (this.runtimeConnecting === request) this.runtimeConnecting = null }
  }

  private async openRuntime(epoch: number): Promise<void> {
    try {
      this.unsubscribeConnectionAvailable?.()
      this.unsubscribeConnectionAvailable = this.kernel.onConnectionAvailable(() => {
        // Readiness may settle while an earlier caller's observation is still unwinding.
        // Join that exact attempt, then observe the same Runtime from the current epoch.
        const previous = this.connectRequest ?? this.runtimeConnecting ?? Promise.resolve()
        void previous.catch(() => {}).then(async () => {
          if (epoch !== this.connectionEpoch || this.connected && this.kernel.isConnected() && !this.connectionNeedsObservation) return
          const recovery = this.reconnectController, generation = this.reconnectGeneration
          try {
            // Dependency completion is observation, not an explicit Retry intent.
            // Join the original attempt without cancelling its fast/slow recovery lane.
            await this.connectOnce(epoch)
            if (recovery && this.reconnectController === recovery) await this.finishReconnect(epoch, generation)
            else if (!recovery && epoch === this.connectionEpoch && !this.connectionNeedsObservation && !this.sessionObservationsUnconfirmed()) this.publisher.publish({ type: 'connection-state', state: 'restored',
              observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' }, evidence: { source: 'run-process', observedAt: Date.now() } })
          } catch { /* The original attempt/lane retains its scoped failure and next observation. */ }
        })
      })
      if (!this.reconnectController && !this.kernel.isConnected()) this.publisher.publish({ type: 'connection-state', state: 'retrying',
        observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
        diagnostic: { code: 'CTXMUX_CONNECTION_OBSERVATION_PENDING', message: 'The original Native connection is not yet confirmed. Durable identities remain readable; Native operations keep their original authority checks.' },
        evidence: { source: 'run-process', observedAt: Date.now() } })
      await this.kernel.connect()
      this.assertConnectionEpoch(epoch)
      this.unsubscribeKernel?.()
      this.unsubscribeKernelErrors?.()
      this.unsubscribeConnectionLost?.()
      this.unsubscribeKernel = this.kernel.onEvent((event) => this.acceptKernelEvent(event))
      this.unsubscribeKernelErrors = this.kernel.onError((error, runId) => {
        const agentSession = runId ? this.registry.findByRun(runRef(runId)) : undefined
        this.publisher.publish({
          type: 'agent-error',
          ...(agentSession ? { agentSessionId: agentSession.agentSessionId } : {}),
          code: error.code,
          message: error.message,
          evidence: {
            source: 'run-process',
            observedAt: Date.now(),
            ...(runId ? { run: runRef(runId) } : {})
          }
        })
      })
      this.unsubscribeConnectionLost = this.kernel.onConnectionLost(() => this.handleConnectionLost(epoch))
      this.assertConnectionEpoch(epoch)
      if (!this.kernel.isConnected()) throw new AgentMuxError('Runtime connection changed during admission.', 'CTXMUX_DISCONNECTED')
      this.connected = true
      this.connectionNeedsObservation = true
      // Availability comes from the transport. Completion of recovery is still observed separately.
      this.publisher.publish({ type: 'connection-state', state: 'restored',
      observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
        diagnostic: { code: 'CTXMUX_CONNECTION_OBSERVATION_PENDING',
          message: 'The original Runtime connection is available. Session recovery observation remains unconfirmed; original terminal input and output remain available. Retry Session observation on this endpoint.' },
        evidence: { source: 'run-process', observedAt: Date.now() } })
    } catch (error) {
      if (epoch === this.connectionEpoch && !this.kernel.isConnected()) this.connected = false
      throw error
    }
  }

  private async open(epoch: number): Promise<void> {
    let phase = 'Runtime connection'
    const observing = (step: string): void => {
      phase = step
      this.publisher.publish({ type: 'connection-state', state: 'restored',
        observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
        diagnostic: { code: 'CTXMUX_CONNECTION_OBSERVATION_PENDING',
          message: `${step} is not yet confirmed. The original Native transport and exact-Run capabilities remain available; durable metadata is readable.` },
        evidence: { source: 'run-process', observedAt: Date.now() } })
    }
    try {
      await this.connectRuntime()
      this.assertConnectionEpoch(epoch)
      observing('lifecycle recovery')
      await this.recoverStaleLifecycles()
      this.assertConnectionEpoch(epoch)
      observing('Session store observation')
      await this.registry.load('local', () => this.assertConnectionEpoch(epoch))
      this.assertConnectionEpoch(epoch)
      observing('Run observation')
      const runs = await this.withRunSnapshot(null, () => this.kernel.list(), (snapshot, wasRemoved) => {
        this.assertConnectionEpoch(epoch)
        const current = snapshot.filter(run => !wasRemoved(run.runId))
        this.backfillEndedRuns(current)
        for (const run of current) this.runPids.set(run.runId, run.pid)
        return current
      })
      // list() 补齐 App 不在运行期间的终局；刚装好的事件订阅只提供此后的新变化。
      this.assertConnectionEpoch(epoch)
      this.synchronizeAgentRuns(runs)
      observing('Hook restoration')
      await this.tryRestoreHookIngress(runs)
      this.assertConnectionEpoch(epoch)
      for (const session of this.registry.list()) {
        const observation = this.currentHookIngressObservation(session)
        if (observation?.phase === 'listen' || observation?.phase === 'binding')
          this.sessionObservationRetries.queue({ session, epoch }, 'hook')
      }
      // Each optional probe retains its exact Session. Shared transport, epoch and
      // Store/identity invariants still fail this observation; auxiliary errors do not.
      observing('terminal capability observation')
      const handshakeErrors: unknown[] = []
      await Promise.all(this.registry.list().map(async (session) => {
        const run = runs.find((candidate) => candidate.runId === session.run.runId)
        if (run?.state.type !== 'running') return
        try {
          await this.ensureTerminalHandshakeOrDegrade(session, run)
        } catch (error) {
          if (
            error instanceof AgentMuxError &&
            error.code === AGENT_TERMINAL_HANDSHAKE_FAILED
          ) {
            this.assertConnectionEpoch(epoch)
            // A Run that vanished during this Session's handshake is a real failure for this exact
            // Agent, but it is not a failure of the shared CtxMux connection. Keep the other Sessions
            // attachable and make the scoped failure visible to the renderer.
            this.publisher.publish({
              type: 'agent-error',
              agentSessionId: session.agentSessionId,
              code: error.code,
              message: error.message,
              evidence: {
                source: 'run-process',
                observedAt: Date.now(),
                run: { ...session.run }
              }
            })
            return
          }
          this.assertConnectionEpoch(epoch)
          if (!this.kernel.isConnected() || error instanceof AgentMuxError &&
            ['INVALID_AGENT_SESSION_STORE', 'AGENT_SESSION_IDENTITY_CONFLICT'].includes(error.code)) {
            handshakeErrors.push(error)
            return
          }
          this.sessionObservationRetries.queue({ session, epoch }, 'terminal')
          this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
            code: error instanceof AgentMuxError ? error.code : 'AGENT_TERMINAL_OBSERVATION_UNCONFIRMED',
            message: `Terminal capability observation is unconfirmed. ${error instanceof Error ? error.message : String(error)}. The original Run and exact-Run capabilities remain available; inspect this Session to retry observation.`,
            evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
        }
      }))
      this.assertConnectionEpoch(epoch)
      if (handshakeErrors.length > 0) throw handshakeErrors[0]
      observing('pending interaction recovery')
      await this.recoverPendingInteractionResponses(runs)
      this.assertConnectionEpoch(epoch)
      this.connected = true
      // Native status is semantic evidence, independent of terminal Attachment/PTY traffic.
      // Each contribution owns one exact retained source and reads only its changed bytes.
      observing('native status observation')
      await Promise.all(this.registry.list().filter(session => runs.some(run =>
        run.runId === session.run.runId && run.state.type === 'running')).map(async session => {
        await this.ensureNativeStatusObservation(session)
      }))
      // 缓刑期的起点。写在这里而不是只写在 `restored` 那侧，是因为首次 connect 也是「连接变健康」——
      // 少了这一句，`connectionHealthySince` 会停在 0，于是第一次掉线时 `now - 0` 必然超过缓刑期、
      // 账被无条件清零，跨成功的界永远攒不起来（即：这道界会变成死代码）。
      this.assertConnectionEpoch(epoch)
      if (!this.kernel.isConnected()) throw new AgentMuxError('Connection changed during recovery observation.', 'CTXMUX_DISCONNECTED')
      this.connectionNeedsObservation = false
      this.connectionHealthySince = Date.now()
      void this.messageNotifications.restore()
      void this.moteInputs.restore()
      this.recovery.restore(this.registry.list())
      for (const session of this.registry.list()) {
        if (runs.some(run => run.runId === session.run.runId && run.state.type === 'running')) {
          this.queueNativeIdentityCapture(session)
        }
      }
      if (this.sessionObservationsUnconfirmed()) {
        this.publisher.publish({ type: 'connection-state', state: 'restored',
          observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
          diagnostic: { code: 'CTXMUX_CONNECTION_OBSERVATION_UNCONFIRMED',
            message: 'The Runtime is available. Some exact Session observations remain unconfirmed; original Run capabilities remain available. Inspect the affected Session or retry observation on this endpoint.' },
          evidence: { source: 'agentmux', observedAt: Date.now() } })
      }
    } catch (error) {
      if (epoch !== this.connectionEpoch) throw error
      if (this.kernel.isConnected()) {
        this.connected = true
        this.connectionNeedsObservation = true
        this.publisher.publish({ type: 'agent-error', code: 'CTXMUX_CONNECTION_OBSERVATION_FAILED',
          message: `${phase} failed: ${error instanceof Error ? error.message : String(error)}. The confirmed Runtime connection and original capabilities were retained; observation will retry.`,
          evidence: { source: 'agentmux', observedAt: Date.now() } })
        this.publisher.publish({ type: 'connection-state', state: 'restored',
          observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
          diagnostic: { code: 'CTXMUX_CONNECTION_OBSERVATION_FAILED',
            message: `${phase} failed: ${error instanceof Error ? error.message : String(error)}. Original terminal capabilities remain available; retry Session observation on this endpoint.` },
          evidence: { source: 'agentmux', observedAt: Date.now() } })
        if (!this.reconnectController) this.scheduleSlowReconnect(epoch, false)
      } else {
        this.connected = false
        this.kernel.resetConnection()
        if (!this.reconnectController) {
          this.publisher.publish({ type: 'connection-state', state: 'retrying',
            observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
            diagnostic: { code: error instanceof AgentMuxError ? error.code : 'CTXMUX_CONNECTION_UNCONFIRMED',
              message: `${phase} is unconfirmed: ${error instanceof Error ? error.message : String(error)}. The original semantic owner and durable identities remain available; the same Native observation will continue.` },
            evidence: { source: 'run-process', observedAt: Date.now() } })
          this.scheduleSlowReconnect(epoch, false)
        }
      }
      throw error
    }
  }

  /** A lost observation invalidates screen evidence, while original Runs and Sessions remain owned by the Runtime. */
  private handleConnectionLost(epoch: number): void {
    if (epoch !== this.connectionEpoch) return
    if (this.reconnecting && !this.connected) return
    this.cancelReconnect()
    epoch = ++this.connectionEpoch
    this.cancelSessionObservations()
    this.cancelInputPreparationObservations()
    this.runtimeConnecting = null
    this.connecting = null
    this.connectRequest = null
    this.connectionNeedsObservation = false
    const now = Date.now()
    // 连续健康满缓刑期 → 清账。判据是「健康了多久」而非「刚刚 restored」：restored 恰恰是抖动那一刻
    // 发生的事，拿它清账等于永远清得掉，这道界就成了死代码。
    if (shouldClearFlapLedger(this.connectionHealthySince, now)) this.reconnectFlaps = 0
    const verdict = judgeReconnectFlap({ flapCount: this.reconnectFlaps })
    this.reconnectFlaps = verdict.flapCount
    this.connected = false
    for (const runId of this.runPids.keys()) {
      const session = this.registry.findByRun(runRef(runId))
      if (session && !this.endedRuns.has(runId)) void this.persistActivityBoundary(session, 'lost', now).catch(error => {
        this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
          code: 'CTXMUX_RECONNECT_ACCOUNTING_FAILED', message: `Connection loss accounting failed: ${error instanceof Error ? error.message : String(error)}. Original Session and Runtime recovery remain available.`,
          evidence: { source: 'agentmux', observedAt: now, run: { runId } } })
      })
    }
    this.cancelProviderReads()
    this.cancelNativeIdentityCaptures()
    // 线断了 ⇒ 一切**长命的屏幕观察**当场失效。这不是卫生，是可观测的行为改变，也是 #628 的关键一环：
    //
    // 掉线时，`observeOutput` 的排空循环把错误交给 adapter 那个**全局** errorListener，而不是交给某次观察
    // 自己的 listener。于是屏幕证据永远不会 `fail()`，挂在它上面那次 `wait()` 也就永不 settle。同时
    // `AgentScreenEvidenceStore.ensure()` 复用旧 entry 的条件是 `runId 相同 && !evidence.failed`——一具
    // **没被标记 failed 的死证据**恰好满足它。所以重连时握手路径那次重挂（open() → ensureTerminalHandshake
    // → observeReadiness）会重新挂到同一具尸体上，照旧永等；readiness 卡在 pending，此后每条 prompt 被
    // AGENT_PROMPT_NOT_READY 拒掉，且没有任何出路。
    //
    // 在这里显式作废，两件事同时发生：挂着的 wait 立刻以 AGENT_PROMPT_READINESS_CANCELLED 结束（dispose()
    // → notify() → inspect() 走 `this.disposed` 那条出口），而下一次 ensure() 因为 entry 已从表里删掉必须
    // 重建。设计 SSOT 写的就是这条：docs/design/agentmux-desktop-interaction.md「失效（resize、重连、gap）
    // 时重建」——重连与 resize、gap 同类。
    //
    // 放在 give-up 判决**之前**（即两条出口共用）：连接判死时同样要作废，否则用户手动 Resume 时依然会
    // 撞上那具尸体。
    //
    // 这两行各买一件事，谁都不是另一个的简写（都由变异实测分开钉住，见 test/client-connection-lost.test.ts
    // 的 #628 那一组）：
    //   `discardAll()`  —— 结束挂着的 wait（dispose → notify → inspect 走 disposed 出口）并强制下一次
    //                      ensure() 重建。删掉它：那条观察永远挂着，且重挂会复用尸体。
    //   `cancelAllReadiness()` —— 清 `readinessCancels`。删掉它：`observeReadiness` 的 .catch 撞
    //                      CANCELLED 会提前 return 而不删表项，于是那条闭包连着它的 AbortController
    //                      永久留着（每次掉线泄一条）。
    this.promptSubmission.cancelAllReadiness()
    this.screenEvidence.discardAll()
    if (verdict.kind === 'give-up') {
      this.scheduleSlowReconnect(epoch)
      return
    }
    this.reconnectController = new AbortController()
    this.reconnecting = true
    this.publisher.publish({
      type: 'connection-state',
      state: 'lost',
      observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
      evidence: { source: 'run-process', observedAt: now }
    })
    void this.reconnectLoop(epoch)
  }

  private async reconnectLoop(epoch: number): Promise<void> {
    const controller = this.reconnectController!
    const generation = this.reconnectGeneration
    const endpointOnly = this.reconnectEndpoint?.only === true
    const result = await runBoundedReconnect({
      signal: controller.signal,
      attempt: () => this.reconnectAttempt(epoch, controller.signal, endpointOnly),
      sleep: (ms) => this.reconnectSleep(ms, controller.signal)
    })
    if (controller.signal.aborted || epoch !== this.connectionEpoch) return
    if (result.kind === 'reconnected') {
      if (endpointOnly) this.finishEndpointReconnect(epoch, generation)
      else await this.finishReconnect(epoch, generation)
    } else if (result.kind === 'exhausted') this.scheduleSlowReconnect(epoch, !endpointOnly)
  }

  private async reconnectAttempt(epoch: number, signal: AbortSignal, endpointOnly: boolean): Promise<void> {
    const endpoint = this.reconnectEndpoint
    if (endpoint) {
      await this.kernel.reobserveConnection(endpoint.runId, signal)
      if (!endpointOnly && this.reconnectEndpoint === endpoint) this.reconnectEndpoint = undefined
    }
    if (!endpointOnly) await this.connectOnce(epoch)
  }

  private observeRuntimeEndpoint(epoch: number, observation: CtxmuxEndpointObservation): void {
    if (epoch !== this.connectionEpoch) return
    this.reconnectEndpoint = { ...observation, only: this.reconnectController ? this.reconnectEndpoint?.only ?? false : true }
    if (this.reconnectController) return
    this.reconnectController = new AbortController()
    this.reconnecting = true
    void this.reconnectLoop(epoch)
  }

  private finishEndpointReconnect(epoch: number, generation: number): void {
    if (epoch !== this.connectionEpoch || generation !== this.reconnectGeneration) return
    this.cancelReconnect()
  }

  private async finishReconnect(epoch: number, generation: number): Promise<void> {
    const current = (): boolean => epoch === this.connectionEpoch && generation === this.reconnectGeneration
    if (!current()) return
    try {
      const endpoint = this.reconnectEndpoint
      if (endpoint) {
        await this.kernel.reobserveConnection(endpoint.runId, this.reconnectController?.signal)
        if (!current()) return
        if (this.reconnectEndpoint === endpoint) this.reconnectEndpoint = undefined
      }
      await this.republishLiveRunState(current)
    } catch (error) {
      if (!current()) return
      this.publisher.publish({ type: 'agent-error', code: 'CTXMUX_RECONNECT_OBSERVATION_FAILED',
        message: `The Runtime connection returned, but Run observation failed: ${error instanceof Error ? error.message : String(error)}. Existing capabilities and identities were retained; observation will retry.`,
        evidence: { source: 'agentmux', observedAt: Date.now() } })
      this.scheduleSlowReconnect(epoch, false)
      return
    }
    if (!current()) return
    if (!this.connected || !this.kernel.isConnected()) { this.scheduleSlowReconnect(epoch); return }
    const restoredAt = Date.now()
    for (const runId of this.runPids.keys()) {
      const session = this.registry.findByRun(runRef(runId))
      if (session && !this.endedRuns.has(runId)) {
        try { await this.persistActivityBoundary(session, 'restored', restoredAt) }
        catch (error) {
          if (!current()) return
          this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
            code: 'CTXMUX_RECONNECT_ACCOUNTING_FAILED', message: `The Runtime connection returned, but recovery accounting failed: ${error instanceof Error ? error.message : String(error)}. The original Session and input remain available.`,
            evidence: { source: 'agentmux', observedAt: restoredAt, run: { runId } } })
        }
        if (!current()) return
      }
    }
    if (!current() || !this.connected || !this.kernel.isConnected()) return
    if (this.connectionNeedsObservation) { this.scheduleSlowReconnect(epoch, false); return }
    this.cancelReconnect()
    if (this.sessionObservationsUnconfirmed()) return
    this.publisher.publish({ type: 'connection-state', state: 'restored',
      observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
      evidence: { source: 'run-process', observedAt: restoredAt } })
  }

  /** One transport attempt per interval after the fast window, without repeating whole fast windows or UI notices. */
  private scheduleSlowReconnect(epoch: number, notify = true, endpoint = this.reconnectEndpoint): void {
    this.cancelReconnect()
    if (epoch !== this.connectionEpoch) return
    const controller = new AbortController()
    this.reconnectController = controller
    this.reconnectEndpoint = endpoint
    this.reconnecting = true
    if (notify) this.publisher.publish({ type: 'connection-state', state: 'retrying',
      observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
      evidence: { source: 'run-process', observedAt: Date.now() } })
    const generation = this.reconnectGeneration
    const schedule = (): void => {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null
        if (controller.signal.aborted || epoch !== this.connectionEpoch) return
        const endpointOnly = endpoint?.only === true
        const attempt = this.reconnectAttempt(epoch, controller.signal, endpointOnly)
        void attempt.then(async () => {
          if (!controller.signal.aborted && epoch === this.connectionEpoch) {
            if (endpointOnly) this.finishEndpointReconnect(epoch, generation)
            else await this.finishReconnect(epoch, generation)
          }
        }, () => {
          if (!controller.signal.aborted && epoch === this.connectionEpoch) schedule()
        })
      }, 30_000)
      this.reconnectTimer.unref?.()
    }
    schedule()
  }

  private cancelReconnect(): void {
    this.reconnectGeneration += 1
    this.reconnectController?.abort()
    this.reconnectController = null
    this.reconnectEndpoint = undefined
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.reconnecting = false
  }

  private currentSessionObservation(target: SessionObservationTarget): boolean {
    if (this.reopensDisposed || target.epoch !== this.connectionEpoch || !this.connected || !this.kernel.isConnected() ||
        this.endedRuns.has(target.session.run.runId)) return false
    const current = this.registry.findByRun(target.session.run)
    return current?.agentSessionId === target.session.agentSessionId &&
      sessionObservationSource(current) === sessionObservationSource(target.session)
  }

  private sessionObservationsUnconfirmed(): boolean {
    if (this.sessionObservationRetries.has()) return true
    for (const [id, observation] of this.hookIngressObservations) {
      const session = this.registry.findByRun(observation.run)
      if (session?.agentSessionId === id && this.currentHookIngressObservation(session)) return true
    }
    return false
  }

  private cancelSessionObservations(): void {
    this.sessionObservationRetries.clear()
    for (const watch of this.nativeStatusWatches.values()) { watch.controller.abort(); watch.observer?.dispose() }
    this.nativeStatusWatches.clear()
    for (const watch of this.nativeConfigurationWatches.values()) { watch.controller.abort(); watch.observer?.dispose() }
    this.nativeConfigurationWatches.clear()
    for (const watch of this.terminalFrontendWatches.values()) watch.controller.abort()
    this.terminalFrontendWatches.clear()
  }

  /** Retry one failed observer; no lifecycle claim, Store reload, directory scan or unrelated handshake. */
  private async retrySessionObservation(target: SessionObservationTarget, kind: SessionObservationKind, signal: AbortSignal): Promise<boolean> {
    const { session } = target
    const current = (): boolean => !signal.aborted && this.currentSessionObservation(target)
    try {
      if (!current()) return false
      const run = await this.kernel.status(session.run.runId)
      if (!current()) return false
      this.assertAgentRun(session, run)
      if (run.state.type !== 'running') { this.backfillEndedRuns([run]); return false }
      if (kind === 'hook') {
        await this.restoreHookBinding(session)
        return current() && !this.currentHookIngressObservation(session)
      }
      if (kind === 'native-status') return await this.ensureNativeStatusObservation(session, true) && current()
      if (kind === 'native-configuration') return await this.ensureNativeConfigurationObservation(session, true) && current()
      await this.ensureTerminalHandshakeOrDegrade(session, run)
      return current()
    } catch (error) {
      if (!current()) return false
      this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
        code: error instanceof AgentMuxError ? error.code : 'AGENT_SESSION_OBSERVATION_UNCONFIRMED',
        message: `${kind} observation is unconfirmed. ${error instanceof Error ? error.message : String(error)}. The original Session, Run and input remain available; observation will retry.`,
        evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
      if (error instanceof AgentMuxError && ['INVALID_AGENT_SESSION_STORE', 'AGENT_SESSION_IDENTITY_CONFLICT'].includes(error.code)) {
        this.connectionNeedsObservation = true
        if (!this.reconnectController) this.scheduleSlowReconnect(target.epoch, false)
      }
      return false
    }
  }

  protected reconnectSleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve() }
      const timer = setTimeout(done, ms)
      timer.unref?.()
      signal?.addEventListener('abort', done, { once: true })
      if (signal?.aborted) done()
    })
  }

  /**
   * 重连成功后，按 daemon 的权威 list() 把每个 run 的当前状态重新发出去。
   *
   * 为什么必须做：渲染端在掉线时把 Agent 置成了 `disconnected`。重连本身不改那个状态——它只证明我们
   * 又能跟 daemon 说话了。真相要从 daemon 重新取：掉线期间某个 run 可能已经退出，那它此刻该收到一条
   * `exited`（经 acceptKernelEvent 合成 exitReason），而不是继续挂在 `disconnected`；还活着的 run 则
   * 收到一条 `running` 的 process-state，把 `disconnected` 洗回真相。少了这一步，重连后一屏 Agent 会
   * 永远停在「已断开」——重连等于没连。
   */
  private async republishLiveRunState(isCurrent: () => boolean = () => true): Promise<void> {
    await this.withRunSnapshot(null, () => this.kernel.list(), async (runs, wasRemoved) => {
      if (!isCurrent()) return
      this.backfillEndedRuns(runs.filter(run => !wasRemoved(run.runId)))
      for (const run of runs) {
        if (!isCurrent()) return
        if (wasRemoved(run.runId)) continue
        this.runPids.set(run.runId, run.pid)
        const agentSession = this.registry.findByRun(runRef(run.runId))
        // 掉线时 markConnectionLost 拆掉了每个 run 的字节泵（attachment.close + attachments.clear）；open()
        // 只重挂了 kernel 事件订阅，没重建泵。少了这一步，重连后一屏 Agent 拿到的是「进程活着、状态又被
        // republish 成 running、恢复横幅消失，可屏幕永远沉默」的终端——本任务的核心缺陷。这里为每个仍在跑、
        // 且有 Agent Session 的 run 重建 attachment，从这个进程已发布的精确 Run 边界续上。
        if (run.state.type === 'running' && agentSession && !this.kernel.hasAttachment(run.runId)) {
          // 重建失败时**不再** republish 成 running。上面那条 agent-error 刚把这个 Session 标成 error，
          // 紧跟一条 running 会把它洗回去：两条事件的 observedAt 都来自同一次 Date.now()，而渲染端
          // reducer 的新鲜度判据是 `>=`（同刻也算新），`run-process` 又不在它的豁免来源里（只豁免
          // native-hook / acp）。于是用户看到的是恢复横幅消失、状态正常、输入框可写，而屏幕永远沉默——
          // 正是这段代码要修的那个缺陷，在它自己的失败分支上原样复活。进程确实还活着，但这一屏的
          // 「running」说的是「你能看到它的输出」，那一点此刻不成立，报 error 才是诚实的。
          const resumed = await this.resumeLiveAttachment(agentSession.agentSessionId)
          if (!isCurrent()) return
          if (resumed === 'dead') {
            // 放行是对的（进程还活着，输入照常送达 Agent——第 2 类），但放行必须配告知：上面那条 agent-error
            // 会被后续会话快照的 `>=` 洗白，且它只在 Activity 视图里短暂存在。落一条**可持久**的降级事实，
            // 说清「输出通道没了、进程没死」，渲染端据此长出一条「输出可能没在显示，把这块 pane 在
            // Activity/Terminal 之间切一下即可重新附着」的服务窗——它挺过视图切换与快照刷新，直到一次
            // 成功的 reattach 就地撤下它（见 attachAgentRun）。
            //
            // 那句文案刻意不点名 Resume：这条降级只在进程还在跑时产生，而 Resume 对 running 的 Run 判出
            // `reattachable` 直接返回投影，不碰 attach（实跑验证过 attach 调用数为 0）。详见
            // clearOutputChannel 的注释与 service-window-notice.ts。
            await this.publishOutputChannelSevered(agentSession)
            continue
          }
          // 截断这一档不能靠跳过 republish：流是活的，这个 run 确实该是 running。于是反过来排——先
          // republish，再披露。同一条 `>=` 规则，谁最后发谁赢：披露走在后面就洗不掉了。早先它排在
          // republish 前面，于是「daemon 把你的历史输出丢了」这句话从未到过屏幕上，用户只看到输出里
          // 一段无法解释的断裂。与失败分支是同一个缺陷的两种形态，这里是另一种解法。
          if (typeof resumed === 'object') {
            this.publisher.publishRunState(this.projectRun(run, agentSession), agentSession.agentSessionId)
            this.publisher.publish({
              type: 'agent-error',
              agentSessionId: agentSession.agentSessionId,
              code: 'OUTPUT_GAP',
              message: 'This Attachment could not replay all output from its requested cursor.',
              evidence: {
                source: 'terminal-output',
                observedAt: Date.now(),
                run: runRef(run.runId),
                outputGap: { kind: 'replay', latestOutputBytes: resumed.latestOutputBytes, ...resumed.gap }
              }
            })
            continue
          }
        }
        this.publisher.publishRunState(
          this.projectRun(run, agentSession),
          agentSession?.agentSessionId
        )
      }
    })
  }
  /**
   * 重连后为一个 Agent Run 重建实时字节泵，并把掉线期间的输出补齐。走的是 {@link reattachAgent} 的
   * 同一个共享核心 {@link attachAgentRun}（身份校验、回滚、pid/输入游标记账），从 Session 自己的
   * 进程内 Attachment 已发布的字节位置续上。
   *
   * 三件不能少的事：
   * - **保留表示意图**：terminal 表示发布真实 fresh snapshot，消费者从 checkpoint source grid 导入
   *   seed 与 ordered tail，再接 live。raw 表示补发原字节，但不提供断连期间的历史 geometry；当前尺寸
   *   不能伪装成发生在 latestOutputBytes 的 resize。snapshot 与 live 由同一个 Attachment owner 排序。
   * - **失败隔离且可见**：一个 run 重建失败绝不连累后面的 run（否则一个坏 run 静默拖死其余全部），但也
   *   不静默吞掉——发一条 agent-error，让「全失败」不与「全成功」同形。
   * - **截断可见**：daemon 已把游标处的字节逐出（first_available_byte > cursor）时如实报 gap。
   *
   * 返回这个 run 实时流的三种归宿，而不是一个 boolean。两种「不是干净接上」需要调用方做**相反**的事，
   * boolean 折不住：
   * - `'live'`：接上了，没有截断。照常 republish 成 running。
   * - `'dead'`：没接上。**跳过** republish——那条 running 会把刚发的 agent-error 洗回去（同刻时间戳 +
   *   `>=` 新鲜度判据），用户就看不见失败了。
   * - `{ type: 'truncated', gap, latestOutputBytes }`：接上了，但本次 Replay 请求有缺口。携带快照事实，
   *   既要 republish（流确实活着）**又**要披露，所以由调用方按
   *   「先 running 后 error」的顺序发——披露走在后面才洗不掉。gap 事件因此由调用方发出，不在这里发。
   */
  private async resumeLiveAttachment(agentSessionId: string): Promise<'live' | 'dead' | {
    type: 'truncated'
    gap: NonNullable<CtxmuxAdapterAttachment['gap']>
    latestOutputBytes: number
  }> {
    let attached: CtxmuxAdapterAttachment
    try {
      const runId = this.requireAgentSession(agentSessionId).run.runId
      const view = this.kernel.continuationView(runId)
      const afterByte = this.kernel.continuationByte(runId)
      ;({ attached } = await this.attachAgentRun(agentSessionId, afterByte, (snapshot, current) => {
        if (view === 'terminal') {
          this.publisher.publish({
            ...snapshot,
            type: 'terminal-snapshot',
            agentSessionId: current.agentSessionId,
            afterByte,
            run: this.projectRun(snapshot.run, current)
          })
        } else {
          for (const event of snapshot.replay) this.publisher.publishRunEvent(event, current)
        }
      }, view))
    } catch (error) {
      this.publisher.publish({
        type: 'agent-error',
        agentSessionId,
        code: error instanceof AgentMuxError ? error.code : 'RECONNECT_REATTACH_FAILED',
        message: `Live output could not be resumed for this Agent after reconnect. ${
          error instanceof Error ? error.message : String(error)
        }`,
        evidence: { source: 'run-process', observedAt: Date.now() }
      })
      return 'dead'
    }
    // 把本次快照的 Gap 事实带给调用方，在它 republish 之后披露。
    return attached.gap
      ? { type: 'truncated', gap: attached.gap, latestOutputBytes: attached.run.latestOutputBytes }
      : 'live'
  }

  /**
   * 落一条可持久的「输出通道断了、进程没死」降级事实，并把它投影给渲染端（原则 11 第 2 类）。
   *
   * 与 `publishDeliveryDegrade` 同一手法：Store 是观测面、不是输入通道——事实写不进去绝不许反过来
   * 挡住一个 CtxMux 刚证明还在跑的 Run（那就把第 2 类降级又变回了阻断）。持久化失败时退回一条只对
   * 本次调用有效的内存标记，照常投影。
   */
  private async publishOutputChannelSevered(session: AgentMuxStoredAgentSession): Promise<void> {
    const degraded: AgentTerminalOutputChannelState = {
      state: 'severed',
      mode: 'degraded',
      reason: 'reattach-failed',
      run: { ...session.run },
      observedAt: Date.now()
    }
    let next: AgentMuxStoredAgentSession
    let local: LocalSessionObservation | undefined
    try {
      next = await this.updateExactAgentSession(
        session.agentSessionId,
        session.run,
        (current) => ({
          ...current,
          terminalOutputChannel: structuredClone(degraded),
          updatedAt: Math.max(current.updatedAt, degraded.observedAt)
        })
      )
    } catch (persistError) {
      const canonical = this.requireAgentSession(session.agentSessionId)
      if (!sameRun(canonical.run, session.run)) throw persistError
      next = {
        ...structuredClone(canonical),
        terminalOutputChannel: structuredClone(degraded),
        updatedAt: Math.max(canonical.updatedAt, degraded.observedAt)
      }
      local = 'terminalOutputChannel'
    }
    this.publishSession(next, undefined, local)
  }

  /**
   * 撤下「输出通道断了」的降级事实——恢复路径。一次成功的 reattach 就地清除，让服务窗消失。
   * 缺席即无事，幂等。
   *
   * 谁会走到这里：自动重连（`resumeLiveAttachment`）、以及渲染端**重新建立 attachment** 时
   * （runtime-controller 在没有既有 owner 时调 `reattachAgent`，即一次视图重挂）。
   *
   * 谁**不会**：用户点 Resume。这条降级只在进程还在跑时产生，而 Resume 走 `ensureAgentContinuity`，
   * 对 running 的 Run 判出 `reattachable` 就直接返回投影，不碰 attach；观察刷新沿公开
   * refreshRunAttachment 取得准确 continuation；原 live owner 已不可用时才恢复它，
   * 真实 attach 成功后才撤销对应输出通道事实。
   */
  private async clearOutputChannel(session: AgentMuxStoredAgentSession, observationOrigin?: AgentMuxObservationOrigin): Promise<void> {
    if (!session.terminalOutputChannel) return
    const next = await this.updateExactAgentSession(
      session.agentSessionId,
      session.run,
      (current) => {
        if (!current.terminalOutputChannel) return current
        const cleared = { ...current }
        delete cleared.terminalOutputChannel
        return { ...cleared, updatedAt: Math.max(cleared.updatedAt, Date.now()) }
      }
    )
    this.publishSession(next, observationOrigin)
  }

  /**
   * 把 daemon 快照里已经终结的 run 补进终结台账。
   *
   * 为什么必须有这一处：实时事件流不是「run 终结了」的唯一到达路径，而是**在场时**的那一条。两个窗口里
   * 它压根不存在——掉线期间（事件流断了）、以及 App 没在跑的时候（冷启动）。在这两个窗口里退出的 run，
   * 台账里没有它，于是 acceptHookEvent 那道「已终结不收 hook」的闸门放行它迟到的 hook，Agent 被点亮成
   * `working` 且**永久转圈**：exited 之后再不会有 process-state 来拨正它，而 working 的时钟衰减只降到
   * running，降不到 exited。两个窗口都实测复现过（一次掉线重连、一次冷启动 open）。
   *
   * 只补空缺、**绝不覆盖**已有记录：wire 断（handleConnectionLost）不清台账，所以重连后这份 list() 会
   * 把掉线**之前**就已实时收到过退出事件的 run 再报一遍。那些 run 的原因是带着停止意图算出来的，是更好
   * 的答案；覆盖它等于把 `user-stopped` 降级成 `unknown`。反向的次序不会发生：`open()` 先 list()、后订阅
   * 事件，被 list() 报成已退出的 run 此后不会再产出退出事件。
   *
   * 记下的原因不许假装知道：daemon 只报 code/signal，永远不知道那次退出是不是我们主动关的。所以走与实时
   * 路径**同一个** classifyRunExit、喂同一份停止意图台账（意图一次性，读完即删）——冷启动时那份意图天然
   * 是空的，于是裸 0 如实归为 `unknown` 而不是冒充「干净完成」。非 exited 的终结记 `undefined`，与实时
   * 路径一致：台账里的 `undefined` 表示「有记录但当时不可分类」。
   */
  private backfillEndedRuns(runs: readonly CtxmuxAdapterRun[]): void {
    for (const run of runs) {
      if (run.state.type === 'running') continue
      if (this.endedRuns.has(run.runId)) continue
      const stopRequested = this.stopRequestedRuns.delete(run.runId)
      this.endedRuns.set(run.runId, {
        exitReason: run.state.type === 'exited'
          ? classifyRunExit({
              stopRequested,
              exitCode: run.state.code,
              ...(run.state.signal === null ? {} : { exitSignal: run.state.signal })
            })
          : undefined,
        // A snapshot carries no transition time; the first time Core sees this end is its time from now on.
        endedAt: Date.now()
      })
      const agentSession = this.registry.findByRun(runRef(run.runId))
      this.releaseEndedRunHook(runRef(run.runId), agentSession)
      if (agentSession) { this.invalidateEndedRunReadiness(agentSession, runRef(run.runId)); this.recovery.wake(agentSession.agentSessionId) }
    }
  }

  /**
   * A terminal process-state event outranks a screen observer that is still pending. Leaving that
   * epoch in the Session store makes the next prompt report "Run is still running" even though the
   * only truthful action is resume/restart. Cancellation is synchronous; store cleanup is async and
   * publishes the canonical Session projection when it lands.
   */
  private invalidateEndedRunReadiness(
    session: AgentMuxStoredAgentSession,
    endedRun: AgentMuxRunRef
  ): void {
    this.promptSubmission.cancelReadiness(session.agentSessionId)
    void this.registry.update(
      session.agentSessionId,
      endedRun,
      (current) => {
        if (!sameRun(current.run, endedRun)) return current
        if (!current.terminalPromptReadiness && !current.terminalPromptSubmission && !current.terminalPromptDelivery) {
          return current
        }
        const next = { ...current }
        delete next.terminalPromptReadiness
        delete next.terminalPromptSubmission
        delete next.terminalPromptDelivery
        return { ...next, updatedAt: Math.max(next.updatedAt, Date.now()) }
      }
    ).then((next) => {
      this.publishSession(next)
    }).catch((error: unknown) => {
      // The Session may have been retired/resumed between the process event and this cleanup. That
      // is already the desired outcome; do not turn the successful terminal event into another error.
      if (error instanceof AgentMuxError && (
        error.code === 'STALE_AGENT_SESSION' ||
        error.code === 'UNKNOWN_AGENT_SESSION'
      )) return
      this.publisher.publish({
        type: 'agent-error',
        agentSessionId: session.agentSessionId,
        code: error instanceof AgentMuxError ? error.code : 'AGENT_PROMPT_READINESS_FAILED',
        message: error instanceof Error ? error.message : String(error),
        evidence: { source: 'run-process', observedAt: Date.now(), run: { ...endedRun } }
      })
    })
  }

  disconnect(): void {
    for (const creation of this.activeCreations.values()) creation.controller.abort()
    this.cancelReconnect()
    this.cancelSessionObservations()
    this.cancelProviderReads()
    this.cancelNativeIdentityCaptures()
    this.connectionEpoch += 1
    this.cancelInputPreparationObservations()
    this.connectionNeedsObservation = false
    this.connected = false
    this.runtimeConnecting = null
    this.connecting = null
    this.connectRequest = null
    this.reconnecting = false
    this.unsubscribeKernel?.()
    this.unsubscribeKernel = null
    this.unsubscribeKernelErrors?.()
    this.unsubscribeKernelErrors = null
    this.unsubscribeConnectionLost?.()
    this.unsubscribeConnectionLost = null
    this.unsubscribeConnectionAvailable?.()
    this.unsubscribeConnectionAvailable = null
    this.kernel.disconnect()
    this.runPids.clear()
    this.hookNativeWitnesses.clear()
    this.stopRequestedRuns.clear()
    this.endedRuns.clear()
    this.hookTurnPhases.clear()
    for (const lane of this.agentInputLanes.values()) {
      for (const observation of lane.renderObservations) {
        const cancellation = new AgentMuxError(
          'Input observation cancelled because its Core client disconnected.', 'AGENT_INPUT_OBSERVATION_CANCELLED',
          JSON.stringify({ source: 'client-disconnect' }))
        if (observation.protocolInput) observation.protocolInput.cancelled ??= cancellation
        observation.controller.abort(cancellation)
      }
    }
    // Keep the original tail until its actual operation settles. A reconnect
    // cannot let a new raw/typed writer overtake an Input whose ACK is pending.
    this.promptSubmission.cancelAllReadiness()
    this.screenEvidence.discardAll()
  }

  async dispose(): Promise<void> {
    for (const creation of this.activeCreations.values()) creation.controller.abort()
    // Diagnostic IO keeps its own writer lock until settlement. It must not delay
    // healthy business ownership transfer or acquiring the new Core lease.
    void this.startupDiagnostics.dispose()
    this.messageNotificationsUnsubscribe()
    await this.messageNotifications.dispose()
    await this.moteInputs.dispose()
    this.messageObservationDisposed = true; this.messageObservation?.dispose(); this.messageObservation = undefined
    await this.recovery.dispose()
    this.inputWaitingDisposed = true
    clearTimeout(this.inputWaitingRestoreRetry)
    this.inputWaitingUnsubscribe()
    for (const value of this.inputWaitingContexts.values()) value.controller.abort()
    this.inputWaitingContexts.clear()
    this.inputWaitingByRecipient.clear()
    // Release pre-gate observers, then let an already authorized operation
    // settle through its original bounded Native owner before disposing it.
    await this.inputWaitingRestore
    await Promise.allSettled([...this.inputWaitingRecipients.values()].map(value => value.pending))
    this.cancelReconnect()
    this.reopensDisposed = true
    for (const watch of this.terminalFrontendWatches.values()) watch.controller.abort()
    this.terminalFrontendWatches.clear()
    this.providerReadsDisposed = true
    this.conversationReadState.dispose()
    this.cancelProviderReads()
    this.historyObservationPool.dispose()
    for (const resources of this.historyObservationControllers.values()) {
      for (const resource of resources) resource.controller.abort(new AgentMuxError(
        'History observer client was disposed.', 'AGENT_SESSION_HISTORY_CANCELLED'))
    }

    await Promise.allSettled([...this.hookRestorations.values()].map(entry => entry.pending))
    await this.hookServer.stop()
    this.disconnect()
    await Promise.all(this.nativeStatusSettlements)
    await this.registry.releaseReopenOwner()
    await Promise.allSettled([...this.hookBindings.values()].map(async (binding) => await binding.close()))
    this.hookBindings.clear()
    this.hookIngressObservations.clear()
    this.nativeCurrentActivities.clear()
    this.pendingLifecycleBindings.clear()
    await this.acp.dispose()
    this.nativeConfigurations.clear()
    this.contextWindows.clear()
    this.publisher.dispose()
  }

  /**
   * Registers a synchronous observation callback. Copy work into a
   * Consumer-owned bounded queue before returning if asynchronous handling is
   * required. Promise-returning callbacks are detached with a diagnostic; fix and explicitly
   * subscribe again. Other Consumers and Run capabilities remain available.
   */
  /** Observe only existing events for this original Run; use attachTerminal for its byte lease. */
  onRunEvent<Result>(runId: string, listener: AgentMuxClientEventListener<Result>, options?: AgentMuxClientEventListenerOptions): () => void {
    return this.publisher.onRunEvent(runId, listener, options)
  }

  onEvent<Result>(listener: AgentMuxClientEventListener<Result>, options?: AgentMuxClientEventListenerOptions): () => void {
    // Each selected registration takes its own current journal cut. A late reader
    // cannot mistake an older shared observer's catch-up for a newly arrived message.
    let active = true, through: number | undefined, stop = () => {}, opening: Promise<void> | undefined, retryCut = false
    const selected = options?.observeMessages === true
    const legacy = options?.observeMessages === undefined
    let observation: ReturnType<typeof observeMessageJournal> | undefined
    const establishCut = () => {
      if (!active || !selected || through !== undefined || !observation) return
      if (opening) { retryCut = true; return }
      retryCut = false
      const current = observation
      opening = this.messageQueue.messageChanges().then(async cut => {
        if (!active || this.messageObservation !== current) return
        through = cut.cut.throughSequence
        await current.refresh()
      }).catch(error => {
        if (active) this.publisher.publishTo(receive, { type: 'agent-message-observation', state: 'unavailable',
          code: 'AGENT_MESSAGE_OBSERVATION_UNAVAILABLE', message: error instanceof Error ? error.message : String(error) })
      }).finally(() => {
        opening = undefined
        if (retryCut) { retryCut = false; establishCut() }
      })
    }
    const receive = (event: AgentMuxClientEvent) => {
      if (options?.observeMessages === false && (event.type === 'agent-message-changed' || event.type === 'agent-message-observation')) return
      if (selected && (event.type === 'agent-message-changed' || event.type === 'agent-message-observation')) {
        // Recovery establishes THIS reader's new current cut, never borrows an
        // older reader's cursor and never replays the interval that was unknown.
        if (through === undefined && (event.type === 'agent-message-changed' || event.state === 'available')) establishCut()
        if (event.type === 'agent-message-changed' ? through === undefined || event.sequence <= through
          : event.state === 'available' && through === undefined) return
      }
      return listener(event)
    }
    const release = this.publisher.onEvent(receive, { ...options, onError: error => { stop(); if (options?.onError) options.onError(error); else console.error(error) } })
    if (selected) this.messageEventReaders++
    if (legacy) this.messageLegacyEventReaders++
    observation = this.observeMessageReads()
    establishCut()
    stop = () => {
      if (!active) return
      active = false
      release()
      if (selected) this.messageEventReaders--
      if (legacy) this.messageLegacyEventReaders--
      if (!this.messageEventReaders && !(this.messageReadUsed && this.messageLegacyEventReaders)) {
        this.messageObservation?.dispose(); this.messageObservation = undefined
      }
    }
    return stop
  }

  private observeMessageReads() {
    if (this.messageObservationDisposed || !(this.messageReadUsed && this.messageLegacyEventReaders || this.messageEventReaders) || !this.publisher.hasEventListeners) return
    this.messageObservation ??= observeMessageJournal(this.messageQueue, event => {
      this.publisher.publish(event)
      if (!this.publisher.hasEventListeners) { this.messageObservation?.dispose(); this.messageObservation = undefined }
    })
    return this.messageObservation
  }

  /** A scoped, fresh observation; intentionally available before Runtime connection or repair. */
  async inspectManagedHooks(providerId: AgentProviderId, options: {
    workspacePath?: string
    env?: Readonly<Record<string, string | undefined>>
    command?: string
    args?: readonly string[]
    endpoint?: { url: string; token: string }
  } = {}): Promise<AgentManagedHookInspection & { workspacePath: string | null }> {
    const workspacePath = options.workspacePath ?? null
    try {
      const provider = this.providers.get(providerId)
      const strategy = provider.catalog.hookStrategy
      if (strategy.kind !== 'native' || strategy.installation === 'unmanaged') {
        return { ...unsupportedManagedHook(providerId, strategy), workspacePath }
      }
      const planEnv = options.env
      const launchCarried = strategy.installation === 'launch-carried'
      const plan = this.managedHookPlan(provider, { ...(workspacePath === null ? {} : { workspacePath }), ...(planEnv ? { env: planEnv } : {}), ...(options.endpoint ? { endpoint: options.endpoint } : {}) })
      if (!plan && !launchCarried) return { ...managedHookObservation(providerId, 'skipped', 'HOOK_PLAN_CONTEXT_UNAVAILABLE',
        'Provide the existing native binding context or a managed Hook plan; inspection does not create a binding.'), workspacePath }
      const disk: AgentManagedHookInspection = launchCarried
        ? { providerId, checkedAt: Date.now(), status: 'partial', code: 'HOOK_NATIVE_LOADING_UNCONFIRMED',
          action: 'Inspect the native loading of the declarations carried by this launch.', targets: [] }
        : await this.hookInstaller.inspect(plan!)
      if ((!launchCarried && disk.status !== 'installed') || !provider.inspectHookActivation) return { ...disk, workspacePath }
      if (workspacePath === null) {
        return { ...disk, workspacePath, status: 'partial', code: 'HOOK_NATIVE_LOADING_UNCONFIRMED',
          action: 'Choose the execution workspace to check native Hook loading there.' }
      }
      if (this.providerReadsDisposed) return { ...disk, workspacePath, status: 'error', code: 'AGENT_HOOK_READ_CANCELLED',
        action: 'The inspection client was disposed. Inspect with an active client.' }
      if (this.providerReads.size >= PROVIDER_READ_MAX_CONCURRENT) return { ...disk, workspacePath, status: 'error', code: 'AGENT_HOOK_READ_BUSY',
        action: 'Native reading is busy. Retry after a current read finishes.' }
      const lifetime = this.providerReadLifetime('hooks')
      const { controller } = lifetime
      let activation
      try {
        const launch = launchCarried ? provider.buildLaunch({ workspacePath, prompt: '',
          args: options.args ?? [], env: Object.fromEntries(Object.entries(planEnv ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined)), commandOverride: resolveAgentExecutable(options.command, provider.executable) }) : null
        activation = await lifetime.read(provider.inspectHookActivation({
          plan: plan ?? { providerId, mutations: [] }, workspacePath,
          command: launch?.command ?? resolveAgentExecutable(options.command, provider.executable), args: launch?.args ?? options.args ?? [],
          env: launch ? { ...launch.env, ...options.env } : options.env ?? {}, signal: controller.signal
        }))
        controller.signal.throwIfAborted()
      } catch {
        return { ...disk, workspacePath, checkedAt: Date.now(), status: 'error',
          code: controller.signal.aborted ? controller.signal.reason?.code === 'AGENT_HOOK_READ_TIMEOUT'
            ? 'AGENT_HOOK_READ_TIMEOUT' : 'AGENT_HOOK_READ_CANCELLED' : 'HOOK_ACTIVATION_CHECK_FAILED',
          action: 'The scoped native Hook check did not complete. Check the Provider configuration and native reader, then inspect again.' }
      } finally {
        lifetime.close()
      }
      return { ...disk, workspacePath, checkedAt: Date.now(), status: activation.active ? 'installed' : 'partial',
        code: activation.code, action: activation.action }
    } catch (error) {
      return { ...managedHookInspectionFailure(providerId, error), workspacePath }
    }
  }

  catalog(): AgentCatalogEntry[] {
    return this.providers.catalog()
  }

  agentSessions(): AgentMuxAgentSession[] {
    return this.registry.list().map(session => this.projectSession(session))
  }

  /** @internal Read-only opening port on this Client's existing metadata owner. Not a wire method. */
  readonly metadata = {
    pendingIds: (): readonly string[] => this.registry.pendingMetadataIds(),
    resolveRaw: async (agentSessionId: string): Promise<AgentMuxAgentSession> => this.projectSession(await this.resolveRawAgentSession(agentSessionId)),
    read: async (agentSessionId: string, consume: (session: AgentMuxAgentSession | null) => void, signal?: AbortSignal): Promise<void> => {
      await this.registry.readMetadata(agentSessionId, session => {
        const started = !session && this.registry.has(agentSessionId) ? this.registry.get(agentSessionId) : null
        const retained = session ?? (started?.creation?.persistence === 'unconfirmed' ? started : null)
        consume(retained ? this.projectSession(retained) : null)
      }, signal)
    },
    retainObservation: (current: AgentMuxAgentSession | null, queued: readonly AgentMuxClientEvent[]): AgentMuxClientEvent | null => {
      const latest = queued.at(-1) as (Extract<AgentMuxClientEvent, { type: 'agent-session' }> & { [localSessionObservation]?: LocalSessionObservation }) | undefined
      const field = latest?.[localSessionObservation]
      // A later canonical publication (including an accurate clear), retirement, or new Run
      // covers the old local warning. Only the last exact transient observation survives.
      if (!field || !current || latest?.type !== 'agent-session' || !sameRun(current.run, latest.session.run)) return null
      return { ...latest, session: { ...current, [field]: structuredClone(latest.session[field]) } }
    }
  }

  /** Read the original namespace cut before freezing a new prompt-bearing creation. */
  async readAgentInputEpoch(): Promise<string | undefined> { return await this.store.readInputEpoch() }

  /** Exact durable identity, without inventory, adoption or a Run probe. */
  async readAgentSession(agentSessionId: string): Promise<AgentMuxAgentSession | null> {
    return await this.withSessionRecordRead(agentSessionId, async () => {
      safeId(agentSessionId, 'Agent Session id')
      let canonical!: AgentMuxStoredAgentSession | null
      await this.registry.readMetadata(agentSessionId, session => { canonical = session })
      if (canonical) {
        if (canonical.agentSessionId !== agentSessionId) throw new AgentMuxError(
          'The original Session metadata belongs to another identity. Existing Runs are retained.', 'AGENT_SESSION_STORE_READ_UNCONFIRMED')
        if (await this.acp.refreshPendingInteraction(agentSessionId, canonical.run)) {
          await this.registry.readMetadata(agentSessionId, session => { canonical = session })
          if (!canonical) return null
        }
        return this.projectSession(await this.registry.readStartedResume(canonical))
      }
      const started = this.registry.has(agentSessionId) ? this.registry.get(agentSessionId) : undefined
      return started?.creation?.persistence === 'unconfirmed' ? this.projectSession(started) : null
    })
  }

  /** Current durable identities, without replacing the active registry or probing Runs. */
  async readAgentSessions(): Promise<AgentMuxAgentSession[]> {
    const durable = await Promise.all((await loadAgentSessionMetadata(this.store)).map(session => this.registry.readStartedResume(session)))
    // A prepared creation can have an actual started Run before its commit is acknowledged.
    // Expose that real projection as explicitly unconfirmed; durable identities always take precedence.
    return [...durable, ...this.registry.list().filter(session => session.creation?.persistence === 'unconfirmed' &&
      !durable.some(current => current.agentSessionId === session.agentSessionId))].map(session => this.projectSession(session))
  }

  /** Exact durable facts precede the registry, including an original creation's later retirement. */
  private async readCreationSession(agentSessionId: string, createOperationId?: string): Promise<Extract<AgentMuxAgentCreationInspection, { kind: 'agent' | 'retired-agent' }> | undefined> {
    if (createOperationId !== undefined) {
      const originalId = await this.store.loadCreationSessionId(createOperationId)
      if (originalId && originalId !== agentSessionId) throw new AgentMuxError(
        'This creation operation belongs to another original Session. Inspect its existing identity without repeating creation.',
        'AGENT_CREATION_OPERATION_CONFLICT', undefined, { disposition: 'not_applied', confirmedInputBytes: null })
    }
    const durable = await this.store.readMetadata(agentSessionId)
    const retired = await this.store.readRetiredAgentSession(agentSessionId)
    if (retired) {
      if (!retired.history?.creation) throw new AgentMuxError(
        'The retired Agent has no confirmed original creation record. Its retirement and retained history are preserved.', 'AGENT_CREATION_UNKNOWN')
      if (createOperationId !== undefined && retired.history.creation.createOperationId !== createOperationId) throw new AgentMuxError(
        'This retired Session belongs to another original creation operation. Keep both identities and inspect the original operation.',
        'AGENT_CREATION_OPERATION_CONFLICT', undefined, { disposition: 'not_applied', confirmedInputBytes: null })
      const { nativeCreationKeys: _privateCreationKeys, executorInvocation: _invocation, interactionOperations: _interactions, ...publicRetirement } = retired
      return { kind: 'retired-agent', ...publicRetirement }
    }
    if (durable) {
      if (createOperationId !== undefined) this.assertCreationOperation(durable.creation?.createOperationId, createOperationId)
      return this.projectSession(durable)
    }
    const started = this.registry.has(agentSessionId) ? this.registry.get(agentSessionId) : undefined
    if (started?.creation?.persistence === 'unconfirmed' && createOperationId !== undefined)
      this.assertCreationOperation(started.creation.createOperationId, createOperationId)
    return started?.creation?.persistence === 'unconfirmed' ? this.projectSession(started) : undefined
  }

  private assertCreationOperation(actual: string | undefined, expected: string): void {
    if (actual !== expected) throw new AgentMuxError(
      'This Session has no matching original creation operation. Its identity and existing capabilities are preserved.',
      actual === undefined ? 'AGENT_CREATION_UNKNOWN' : 'AGENT_CREATION_OPERATION_CONFLICT', undefined,
      { disposition: 'not_applied', confirmedInputBytes: null })
  }

  /** Check both directions before admitting a control or consuming a retained no-Run receipt. */
  private async readCreationCancellationTarget(input: AgentCreationCancellationInput) {
    const existing = await this.readCreationSession(input.agentSessionId, input.createOperationId)
    const closed = await this.store.loadClosedCreation(input.agentSessionId)
    const correlation = await this.store.loadCreationCorrelation(input.agentSessionId)
    const key = agentLifecycleOperationIdentity('create', input.agentSessionId, input.createOperationId)
    for (const reservation of [closed, correlation]) {
      if (!reservation) continue
      if (reservation.agentSessionId !== input.agentSessionId || reservation.operationId !== key ||
        reservation.preparedCreation && reservation.preparedCreation.agentSessionId !== input.agentSessionId)
        throw new AgentMuxError('The retained creation belongs to another original operation or Session.', 'AGENT_CREATION_OPERATION_CONFLICT')
      if (reservation.preparedCreation) this.assertCreationOperation(reservation.preparedCreation.creation?.createOperationId, input.createOperationId)
    }
    return { existing, closed, correlation }
  }

  /** Retained body by exact identity; absence is explicit, never inferred from a control projection. */
  async readAgentFuturePromptIntent(agentSessionId: string, intentId: string): Promise<import('./types.js').AgentFuturePromptIntent | null> {
    return await this.withSessionRecordRead(agentSessionId, async () => {
      safeId(intentId, 'Future message intent id')
      const session = this.requireAgentSession(agentSessionId)
      return await this.store.readFuturePromptIntent(session.agentSessionId, intentId)
    })
  }

  /** A bounded read window over all original future identities, including inactive history. */
  async listAgentFuturePromptIntents(agentSessionId: string, options: { afterIntentId?: string; limit?: number } = {}): Promise<import('./agent-session-store.js').AgentMuxFuturePromptPage> {
    return await this.withSessionRecordRead(agentSessionId, async () => {
      const session = this.requireAgentSession(agentSessionId)
      return await this.store.listFuturePromptIntents(session.agentSessionId, options)
    })
  }

  /** Resolve durable creation bindings before choosing an identity for a new operation. No process or input is started. */
  async resolveAgentCreationSessionId(createOperationId: string): Promise<string> {
    if (typeof createOperationId !== 'string' || !createOperationId.trim() || /[\0\r\n]/u.test(createOperationId)) {
      throw new AgentMuxError('Creation operation id is invalid.', 'INVALID_CONTROL_REQUEST')
    }
    const [storedId, queued] = await Promise.all([
      this.store.loadCreationSessionId(createOperationId), this.messageQueue.readByOperationId(createOperationId)
    ])
    const queuedId = queued?.envelope.recipientSessionId
    if (queued && (queued.envelope.recipient.kind !== 'agent-session' || queued.envelope.recipient.agentSessionId !== queuedId)) {
      throw new AgentMuxError('This operation already names another message target. Keep its original identity.', 'AGENT_CREATION_OPERATION_CONFLICT')
    }
    if (storedId && queuedId && storedId !== queuedId) {
      throw new AgentMuxError('The creation and message owners disagree on this operation. Keep both original identities and inspect the operation.', 'AGENT_CREATION_OPERATION_CONFLICT')
    }
    return storedId ?? queuedId ?? await deriveAgentSessionId(createOperationId)
  }

  private projectPreparedCreation(reservation: Extract<AgentMuxLifecycleReservation, { kind: 'create' }>, closed = false, observedRun?: CtxmuxAdapterRun): AgentMuxAgentCreationInspection {
    const seed = reservation.preparedCreation
    if (!seed?.creation) throw new AgentMuxError('The original preparation is incomplete and remains retained.', 'AGENT_CREATION_UNKNOWN')
    return { kind: closed ? 'closed-agent-creation' : 'prepared-agent-creation', agentSessionId: seed.agentSessionId,
      providerId: seed.providerId, executorId: seed.executorId, hostId: seed.hostId, workspacePath: seed.workspacePath,
      creation: structuredClone(seed.creation), ...(observedRun ? { observation: { runtimeId: this.kernel.creationRuntimeIdentity().runtimeId, retainedRun: { runId: observedRun.runId } } } : {}), ...(reservation.creationResolution ? { resolution: structuredClone(reservation.creationResolution.receipt) } : {}) }
  }

  /** Complete-spec observation only; historical missing launch material is never reconstructed. */
  private async inspectPreparedCreation(reservation: Extract<AgentMuxLifecycleReservation, { kind: 'create' }>): Promise<CtxmuxAdapterRun | null> {
    const dispatch = reservation.preparedDispatch ?? reservation.creationResolution?.observedRetained, seed = reservation.preparedCreation
    if (dispatch) {
      assertPreparedAgentBinding(dispatch.prepared, seed, reservation.operationId, 'AGENT_CREATION_RETAINED_MISMATCH')
      const run = await this.kernel.inspectPreparedStart(decodePreparedRun(dispatch.prepared).request, reservation.operationId, undefined, dispatch.runtime)
      if (run && reservation.creationResolution?.observedRetained && run.runId !== reservation.creationResolution.observedRetained.run.runId)
        throw new AgentMuxError('The original retained observation names another Run. No original identity was rebound.', 'AGENT_CREATION_RETAINED_MISMATCH')
      return run
    }
    const retained = await this.kernel.inspectRetainedStart(reservation.operationId)
    if (!retained) return null
    assertPreparedAgentBinding(retained.prepared, seed, reservation.operationId, 'AGENT_CREATION_RETAINED_MISMATCH')
    return retained.run
  }

  /** Reconcile the original prepared operation, never another Start or input. */
  async inspectAgentCreation(target: string | { createOperationId: string; agentSessionId?: string }): Promise<AgentMuxAgentCreationInspection> {
    const agentSessionId = typeof target === 'string' ? target : await this.store.loadCreationSessionId(target.createOperationId)
    if (!agentSessionId || typeof target !== 'string' && target.agentSessionId !== undefined && target.agentSessionId !== agentSessionId) throw new AgentMuxError(
      'This original creation is unknown or names another Session. No identity was reconstructed.', 'AGENT_CREATION_UNKNOWN')
    const existing = await this.readCreationSession(agentSessionId)
    if (existing?.kind === 'retired-agent' || existing && existing.creation?.persistence !== 'unconfirmed') return existing
    const closed = await this.store.loadClosedCreation(agentSessionId)
    if (closed) return this.projectPreparedCreation(closed, true)
    const correlation = await this.store.loadCreationCorrelation(agentSessionId)
    if (!correlation?.preparedCreation?.creation?.intentDigest) {
      if (existing) return existing
      throw new AgentMuxError('The original creation has no confirmed Session or complete preparation. Its original facts remain retained.', 'AGENT_CREATION_UNKNOWN')
    }
    await this.connectRuntime()
    const run = await this.inspectPreparedCreation(correlation)
    return this.projectPreparedCreation(correlation, false, run ?? undefined)
  }

  /** Durable original-CID withdrawal. It never stops a Run or authorizes a new input. */
  async cancelAgentCreation(value: AgentCreationCancellationInput): Promise<AgentCreationCancellationResult> {
    const input = parseAgentCreationCancellation(value), runtime = await this.agentCreationAuthority()
    const { correlation } = await this.readCreationCancellationTarget(input)
    const acknowledged = await this.store.admitCreationCancellation({ ...input, runtimeId: runtime.runtimeId }) === 'confirmed'
    const active = this.activeCreations.get(input.createOperationId)
    if (active) {
      active.controller.abort(new AgentMuxError('The original creation was explicitly cancelled. Its records and any started Run are retained.', 'AGENT_CREATION_CANCELLED'))
      // The durable control is already visible at Start/input gates. This reader must not wait for an unknown Native ACK.
      return await this.creationCancellationInspection(input, undefined, acknowledged)
    }
    if (correlation?.preparedCreation) {
      // An earlier exact-key fence keeps its own immutable control; this explicit cancellation may advance that same monotone fence.
      try { await this.resolveAgentCreation(correlation.creationResolution?.request ?? input) }
      catch (cause) { return await this.creationCancellationInspection(input, cause instanceof Error ? cause.message : String(cause), acknowledged) }
    }
    return await this.creationCancellationInspection(input, undefined, acknowledged)
  }

  /** Read only the original durable cancellation and exact creation; no fence or input is dispatched. */
  async inspectAgentCreationCancellation(value: AgentCreationCancellationInput): Promise<AgentCreationCancellationResult> {
    return await this.creationCancellationInspection(value)
  }
  private async creationCancellationInspection(value: AgentCreationCancellationInput, issue?: string, acknowledged = false): Promise<AgentCreationCancellationResult> {
    const input = parseAgentCreationCancellation(value), cancellation = await this.store.readCreationCancellation(input.createOperationId)
    const unknown = (message: string): AgentCreationCancellationResult => ({ cancellation, outcome: 'unconfirmed', run: null,
      initialInput: 'unknown', diskDurability: acknowledged ? 'confirmed' : 'unconfirmed', issue: message })
    if (!cancellation) return unknown('The original execution cancellation has not been observed.')
    if (cancellation.agentSessionId !== input.agentSessionId || cancellation.operationId !== input.operationId || cancellation.runtimeId !== (await this.agentCreationAuthority()).runtimeId)
      throw new AgentMuxError('The original cancellation target, control or Runtime changed.', 'AGENT_CREATION_CANCELLATION_CONFLICT')
    const { existing, closed, correlation: pending } = await this.readCreationCancellationTarget(input)
    if (existing) {
      const initial = existing.kind === 'agent' ? (await this.store.readMetadata(input.agentSessionId))?.initialInput : undefined
      const submitted = initial?.key ? await this.inspectAgentPromptSubmission(initial.key) : null
      const creation = existing.kind === 'agent' ? existing.creation : existing.history?.creation
      const confirmed = creation?.initialPrompt === 'confirmed' || creation?.agentMuxContext === 'confirmed' ||
        initial && ['launch-carried','native-admitted','terminal-confirmed'].includes(initial.state) ||
        initial && submitted && this.postLaunchPromptConfirmed(submitted, initial.prompt, initial.message)
      const notRequested = creation?.initialPrompt === 'not-requested' && creation.agentMuxContext === undefined
      const notDispatched = initial?.key && initial.key.expectedRun.runId === existing.run.runId && initial.delivery === 'post-launch' && initial.state === 'prepared' && !submitted
      return { cancellation, outcome: 'created', run: existing.run,
        initialInput: confirmed ? 'already-dispatched' : notDispatched || notRequested ? 'held' : 'unknown',
        diskDurability: acknowledged ? 'confirmed' : 'unconfirmed', issue: issue ?? null }
    }
    if (closed?.creationResolution?.receipt.outcome === 'fenced') return { cancellation, outcome: 'cancelled', run: null, initialInput: 'unknown', diskDurability: acknowledged ? 'confirmed' : 'unconfirmed', issue: null }
    const key = agentLifecycleOperationIdentity('create', input.agentSessionId, input.createOperationId)
    try {
      await this.connectRuntime()
      const retained = await this.kernel.inspectRetainedStart(key)
      if (retained) {
        const { request } = decodePreparedRun(retained.prepared)
        if (retained.prepared.createOperationId !== key || retained.run.lifecycleOperationId !== key || request.env.AGENTMUX_LIFECYCLE_OPERATION_ID !== key || request.env.AGENTMUX_AGENT_SESSION_ID !== input.agentSessionId) return unknown('The retained Native witness belongs to another original Agent. No identity was replaced.')
        return { cancellation, outcome: 'created', run: runRef(retained.run.runId), initialInput: 'unknown',
          diskDurability: acknowledged ? 'confirmed' : 'unconfirmed', issue: issue ?? 'The exact original Native Run is retained; its Core metadata and historical first input remain unconfirmed. No Session was reconstructed.' }
      }
    } catch (cause) { return unknown(issue ?? (cause instanceof Error ? cause.message : String(cause))) }
    return unknown(issue ?? (pending?.preparedDispatch ? 'The original prepared Start has not been confirmed fenced or retained. Inspect this same cancellation.'
      : 'Future original creation and initial input are held; missing Core history does not confirm whether an earlier Native Start occurred. Inspect this same cancellation.'))
  }

  private async assertCreationNotCancelled(createOperationId: string): Promise<void> {
    if (await this.store.readCreationCancellation(createOperationId)) throw new AgentMuxError('This original creation was cancelled. Choose a new explicit intent to start new work.', 'AGENT_CREATION_CANCELLED')
  }

  /** Explicitly observe/fence this exact original key. No Start, successor or input is authorized. */
  async resolveAgentCreation(value: AgentMuxCreationResolveInput, context?: AgentRawInputCallContext): Promise<AgentMuxAgentCreationInspection> {
    const input = parseCreationResolveInput(value), sid = await this.store.loadCreationSessionId(input.createOperationId)
    if (!sid || input.agentSessionId !== undefined && input.agentSessionId !== sid) throw new AgentMuxError(
      'The original creation target is unknown or changed. No replacement identity was created.', 'AGENT_CREATION_UNKNOWN')
    if (this.activeCreations.has(input.createOperationId)) throw new AgentMuxError('The original creation owner is still executing; inspect its operation.', 'AGENT_SESSION_BUSY')
    const existing = await this.readCreationSession(sid, input.createOperationId)
    if (existing && (existing.kind === 'retired-agent' || existing.creation?.persistence !== 'unconfirmed')) {
      const receipt = existing.kind === 'agent' ? existing.creation?.resolution : existing.history?.creation?.resolution
      if (receipt && receipt.operationId !== input.operationId) throw new AgentMuxError('The original creation already has a different resolution. Inspect its retained receipt.', 'AGENT_CREATION_RESOLUTION_CONFLICT')
      return existing
    }
    const closed = await this.store.loadClosedCreation(sid)
    if (closed) {
      if (closed.creationResolution?.request.operationId !== input.operationId) throw new AgentMuxError('The original no-Run creation already has a different resolution.', 'AGENT_CREATION_RESOLUTION_CONFLICT')
      return this.projectPreparedCreation(closed, true)
    }
    const original = await this.store.loadCreationCorrelation(sid)
    if (!original?.preparedCreation) throw new AgentMuxError('The original creation lacks its saved seed. Its identity remains unknown.', 'AGENT_CREATION_RESOLUTION_UNAVAILABLE')
    let observedRetained = original.creationResolution?.observedRetained
    if (!original.preparedDispatch && !observedRetained) {
      await this.connectRuntime()
      const retained = await this.kernel.inspectRetainedStart(original.operationId)
      if (!retained) throw new AgentMuxError('This historical creation has no exact retained witness. No preparation or retirement authority was reconstructed.', 'AGENT_CREATION_RESOLUTION_UNAVAILABLE')
      assertPreparedAgentBinding(retained.prepared, original.preparedCreation, original.operationId, 'AGENT_CREATION_RETAINED_MISMATCH')
      observedRetained = { prepared: retained.prepared, runtime: this.kernel.creationRuntimeIdentity(), run: runRef(retained.run.runId) }
    }
    const pending = await this.registry.admitCreationResolution(original, { ...input, agentSessionId: sid }, { ...(observedRetained ? { observedRetained } : {}), ...(context?.requestSignal ? { signal: context.requestSignal } : {}), ...(context?.assertCurrent ? { assertCurrent: context.assertCurrent } : {}) })
    try {
      await this.connectRuntime()
      let run = await this.inspectPreparedCreation(pending)
      if (!run) {
        // A post-dispatch observation is never retroactive permission to fence an unknown Start.
        if (pending.creationResolution?.observedRetained) return this.projectPreparedCreation(pending)
        const dispatch = pending.preparedDispatch!
        const observed = await this.kernel.observePreparedStartRetirement(pending.operationId, dispatch.runtime)
        if (observed.outcome === 'retired') return this.projectPreparedCreation(await this.store.closeCreation(pending, observed.runtime), true)
        // The durable same-control admission authorizes redriving only this idempotent, monotone original key fence.
        // Passive inspection never spends that authorization. No Start or old input is retried.
        const fence = await this.kernel.retirePreparedStart(decodePreparedRun(dispatch.prepared).request, pending.operationId, dispatch.runtime)
        if (fence.outcome === 'retired') return this.projectPreparedCreation(await this.store.closeCreation(pending, fence.runtime), true)
        run = fence.run
      }
      const session = await this.completePreparedCreate(pending, run)
      if (session.initialInput && (session.creation?.initialPrompt === 'unknown' || session.creation?.agentMuxContext === 'unknown')) this.publisher.publish({ type: 'agent-error', agentSessionId: sid, code: 'AGENT_CREATION_RESOLUTION_INPUT_HELD',
        message: 'The original creation was recovered. Its old initial input remains held with its original unknown outcome; inspect that input before explicitly sending any new request.',
        evidence: { source: 'agentmux', observedAt: Date.now(), run: session.run } })
      return this.projectSession(session)
    } finally { await this.store.releaseCreationResolutionOwner(pending) }
  }

  /** Original creation metadata only; never connects, adopts, resumes or starts a Run. */
  async listAgentSpawns(input: AgentMuxSpawnQuery): Promise<AgentMuxSpawnPage> {
    return await this.store.listSpawns(parseAgentSpawnQuery(input))
  }

  /** Durable capability validation for ingress; a long-lived client cannot cache authorization. */
  async authorizeRetainedAgentCaller(capability: string, callerAgentSessionId: string): Promise<AgentMuxAgentSession> {
    const current = await this.currentStoredAgentSession(callerAgentSessionId)
    this.resolveMessageAuthor(capability, callerAgentSessionId, current)
    return this.projectSession(current)
  }

  /** The durable message owner shared by SDK delivery and public service ingress. */
  agentMessageQueuePath(): string {
    return this.messageQueue.path
  }

  /** Read the original message namespace without opening Runtime or Session observation. */
  async readAgentMessageQueuePath(): Promise<string> {
    return this.messageQueue.path
  }

  agentSession(agentSessionId: string): AgentMuxAgentSession {
    return this.projectSession(this.registry.get(agentSessionId))
  }

  /** Read one canonical Session; a supplied Run remains an exact fence. Passive identity observation may follow. */
  async refreshAgentSession(agentSessionId: string, expectedRun?: AgentMuxRunRef): Promise<AgentMuxAgentSession> {
    this.requireConnected()
    await this.resolveRawAgentSession(agentSessionId)
    const session = await this.registry.refresh(agentSessionId, expectedRun)
    const observationTarget = { session, epoch: this.connectionEpoch }
    this.sessionObservationRetries.prune(observationTarget)
    this.hookNativeWitnesses.delete(session.run.runId)
    this.queueNativeIdentityCapture(session)
    const hookObservation = this.currentHookIngressObservation(session)
    if (hookObservation) {
      this.sessionObservationRetries.queue(observationTarget, 'hook')
    }
    await this.sessionObservationRetries.refresh(observationTarget)
    this.recovery.observe(session, true)
    return this.projectSession(session)
  }

  private retainUnconfirmedLifecycle(error: unknown, expected: AgentMuxStoredAgentSession): AgentMuxStoredAgentSession {
    if (!(error instanceof AgentMuxSessionDurabilityError)) throw error
    const readable = this.registry.get(expected.agentSessionId)
    if (!sameRun(readable.run, expected.run) || readable.providerId !== expected.providerId ||
      readable.hostId !== expected.hostId || readable.workspacePath !== expected.workspacePath) throw error
    return readable
  }

  private cancelNativeIdentityCaptures(): void {
    for (const capture of this.nativeIdentityCaptures.values()) capture.controller.abort()
    this.nativeIdentityCaptures.clear()
    this.nativeIdentityPending.length = 0
  }

  /** Passive, bounded capture never delays create, connection readiness or Agent input. */
  private queueNativeIdentityCapture(session: AgentMuxStoredAgentSession,
    options: Pick<AgentSessionHistoryPageOptions, 'commandOverride' | 'args' | 'env'> = {}): void {
    const provider = this.providers.get(session.providerId)
    const unconfirmed = this.registry.isDurabilityUnconfirmed(session.agentSessionId)
    const managedAcp = session.nativeActor && provider.managedAcp?.protocolId === session.nativeActor.protocolId ? provider.managedAcp : undefined
    if (managedAcp && this.acp.hasBinding(session.agentSessionId, session.run)) return
    const enrichConfirmedIdentity = session.nativeActor?.initializationControl === true && (!session.nativeHandle || session.nativeHandle.kind === 'provider')
    if (session.hostId !== 'local' || (!managedAcp && !unconfirmed && (session.nativeHandle && (!enrichConfirmedIdentity || session.nativeHandle.kind !== 'provider' || session.nativeHandle.transcriptPath !== undefined) || !provider.discoverNativeSession ||
      provider.catalog.resumeStrategy.kind !== 'provider-native')) || !this.connected || !this.kernel.isConnected()) return
    const previous = this.nativeIdentityCaptures.get(session.agentSessionId)
    if (previous && sameRun(previous.run, session.run)) return
    previous?.controller.abort()
    const controller = new AbortController(), epoch = this.connectionEpoch
    const capture = { controller, run: { ...session.run } }
    this.nativeIdentityCaptures.set(session.agentSessionId, capture)
    const execute = async (): Promise<void> => {
      const timer = setTimeout(() => controller.abort(new Error('Native identity capture timed out.')), 10_000)
      let failure: unknown, delayMs = 0
      try {
        while (!controller.signal.aborted) {
          if (delayMs) await new Promise<void>((resolve, reject) => {
            const abort = () => { clearTimeout(delay); reject(controller.signal.reason) }
            const delay = setTimeout(() => { controller.signal.removeEventListener('abort', abort); resolve() }, delayMs)
            controller.signal.addEventListener('abort', abort, { once: true })
            if (controller.signal.aborted) abort()
          })
          try {
            const assertConnection = (): void => {
              controller.signal.throwIfAborted()
              if (epoch !== this.connectionEpoch || !this.connected || !this.kernel.isConnected()) {
                throw new AgentMuxError('Native identity observation changed. Refresh the original Session.', 'AGENT_NATIVE_IDENTITY_UNCONFIRMED')
              }
            }
            const attempt = (async () => {
              assertConnection()
              if (this.registry.isDurabilityUnconfirmed(session.agentSessionId)) {
                const confirmed = await this.registry.confirmDurability(session.agentSessionId, session.run)
                assertConnection()
                if (!managedAcp && (confirmed.nativeHandle && (!enrichConfirmedIdentity || confirmed.nativeHandle.kind !== 'provider' || confirmed.nativeHandle.transcriptPath !== undefined) || !provider.discoverNativeSession)) return confirmed
              }
              if (managedAcp && session.nativeActor) {
                const run = await this.kernel.status(session.run.runId)
                if (run.state.type !== 'running' || run.pid === null) throw new AgentMuxError('The original ACP Run is unavailable.', 'AGENT_ACP_ACTOR_UNCONFIRMED')
                const binding = await managedAcp.attach({ processId: run.pid, nativeActor: session.nativeActor,
                  workspacePath: session.workspacePath, signal: controller.signal })
                try {
                  assertConnection()
                  const current = this.registry.get(session.agentSessionId)
                  if (!sameRun(current.run, session.run) || !isDeepStrictEqual(current.nativeActor, session.nativeActor) ||
                      current.nativeHandle && (current.nativeHandle.kind !== 'provider' || current.nativeHandle.providerId !== provider.id || current.nativeHandle.sessionId !== binding.sessionId)) {
                    throw new AgentMuxError('The ACP observation belongs to a different original actor or native session.', 'AGENT_NATIVE_IDENTITY_CONFLICT')
                  }
                } catch (error) { await binding.close(); throw error }
                await this.acp.bind(session.agentSessionId, binding, session.run, { providerId: provider.id, actorId: session.nativeActor.actorId })
                return this.registry.get(session.agentSessionId)
              }
              return await captureAgentNativeSessionIdentity({ session, provider, registry: this.registry,
                kernel: this.kernel, signal: controller.signal, assertConnection,
                command: resolveAgentExecutable(options.commandOverride, provider.executable),
                args: options.args ?? [], env: options.env ?? {},
                ...(enrichConfirmedIdentity ? { enrichConfirmedIdentity: true } : {}) })
            })()
            const next = await new Promise<AgentMuxStoredAgentSession>((resolve, reject) => {
              const abort = () => reject(controller.signal.reason)
              controller.signal.addEventListener('abort', abort, { once: true })
              attempt.then(resolve, reject).finally(() => controller.signal.removeEventListener('abort', abort))
              if (controller.signal.aborted) abort()
            })
            this.publishSession(next)
            return
          } catch (error) {
            if (!controller.signal.aborted || failure === undefined) failure = error
            if (controller.signal.aborted || error instanceof AgentMuxError && error.code === 'AGENT_ACP_AUTHENTICATION_REQUIRED') throw error
            try { if (!sameRun(this.registry.get(session.agentSessionId).run, session.run)) return }
            catch { return }
            // A healthy CLI can publish its main record after the first few observations.
            // Keep the original cancellable period; this passive wait never owns the input lane.
            delayMs = delayMs === 0 ? 200 : Math.min(2_000, delayMs * 5)
          }
        }
      } catch (error) { failure ??= error }
      finally { clearTimeout(timer) }
      if (epoch !== this.connectionEpoch || !this.connected || !this.kernel.isConnected()) return
      let current: AgentMuxStoredAgentSession
      try { current = this.registry.get(session.agentSessionId) } catch { return }
      if (!sameRun(current.run, session.run)) return
      // Another capture or main Hook can durably confirm this Run while discovery is pending.
      // A retained locator with a source conflict or an unacknowledged save is not that fact.
      if (!managedAcp && current.nativeHandle && !current.nativeSourceObservation && !current.observedNativeHandle &&
        (!enrichConfirmedIdentity || current.nativeHandle.kind === 'provider' && current.nativeHandle.transcriptPath !== undefined &&
          (!session.nativeHandle || matchesProviderNativeSessionTarget(session.nativeHandle, current.nativeHandle))) &&
        !this.registry.isDurabilityUnconfirmed(session.agentSessionId)) {
        this.publishSession(current)
        return
      }
      const code = failure && typeof failure === 'object' && 'code' in failure ? String(failure.code) : ''
      const persistence = this.registry.isDurabilityUnconfirmed(session.agentSessionId) || ['EIO', 'ENOSPC', 'EDQUOT', 'EACCES', 'EPERM', 'EROFS',
        'AGENT_SESSION_STORE_LIMIT', 'AGENT_SESSION_STORE_BUSY', 'AGENT_SESSION_STORE_DURABILITY_UNCONFIRMED'].includes(code)
      const confirmedIdentity = enrichConfirmedIdentity && current.nativeHandle?.kind === 'provider' ? current.nativeHandle : undefined
      this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
        code: persistence ? 'AGENT_NATIVE_IDENTITY_PERSIST_FAILED' : 'AGENT_NATIVE_IDENTITY_UNCONFIRMED',
        message: confirmedIdentity ? `The native conversation ${confirmedIdentity.sessionId} is confirmed. ` +
          `${persistence ? 'Saving its record locator is unconfirmed.' : 'Its record locator/source could not be confirmed.'} ` +
          `The original Run and input are kept. Refresh this Session to retry native activity observation. ${failure instanceof Error ? failure.message : ''}` :
          `${persistence ? 'Saving the native recovery identity is unconfirmed.' : 'The native recovery identity could not be confirmed.'} ` +
          `The original Agent and input are kept. Refresh this Session to retry; recovery after Run loss is not yet confirmed. ${failure instanceof Error ? failure.message : ''}`,
        evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
    }
    const start = (): void => {
      if (controller.signal.aborted) { this.nativeIdentityPending.shift()?.(); return }
      this.nativeIdentityActive++
      void execute().finally(() => {
        this.nativeIdentityActive--
        if (this.nativeIdentityCaptures.get(session.agentSessionId) === capture) this.nativeIdentityCaptures.delete(session.agentSessionId)
        this.nativeIdentityPending.shift()?.()
      })
    }
    if (this.nativeIdentityActive < 4) start()
    else this.nativeIdentityPending.push(start)
  }

  /** User confirmation changes this Run's conversation binding, never the Run or spatial identity. */
  async confirmAgentNativeSession(value: AgentMuxNativeSessionConfirmationInput): Promise<AgentMuxNativeSessionConfirmation> {
    const input = parseAgentNativeSessionConfirmation(value)
    const requested = await this.registry.refresh(input.agentSessionId, input.expectedRun)
    // A durable retry is a read, independent of a presently unavailable Runtime witness.
    const reconcile = (current: AgentMuxStoredAgentSession): AgentMuxNativeSessionConfirmation | undefined => {
      const previous = [current.nativeConfirmation, ...(current.nativeConfirmationHistory ?? [])].find(receipt => receipt?.operationId === input.operationId)
      if (!previous) return undefined
      if (!sameRun(previous.run, input.expectedRun) || !sameNativeHandle(previous.previousNativeHandle, input.expectedNativeHandle) ||
        !sameNativeHandle(previous.nativeHandle, input.candidateNativeHandle) || previous.candidateObservedAt !== input.expectedObservationAt) {
        throw new AgentMuxError('This confirmation operation belongs to another native transition.', 'AGENT_NATIVE_CONFIRMATION_CONFLICT')
      }
      return { session: this.projectSession(current), confirmation: structuredClone(previous), persisted: true,
        current: current.nativeConfirmation?.operationId === previous.operationId && sameRun(current.run, previous.run) && sameNativeHandle(current.nativeHandle, previous.nativeHandle) }
    }
    const reconciled = reconcile(requested)
    if (reconciled) {
      if (this.registry.isDurabilityUnconfirmed(input.agentSessionId)) await this.registry.confirmDurability(input.agentSessionId, input.expectedRun)
      return reconciled
    }
    this.requireConnected()
    return await this.serializeAgentInput(requested, async (session, run) => {
      const current = await this.registry.refresh(input.agentSessionId, input.expectedRun)
      const reconciled = reconcile(current)
      if (reconciled) {
        if (this.registry.isDurabilityUnconfirmed(input.agentSessionId)) await this.registry.confirmDurability(input.agentSessionId, input.expectedRun)
        return reconciled
      }
      const selected = current.nativeSourceObservation?.state === 'ambiguous'
      const targetChanged = !sameNativeHandle(input.expectedNativeHandle, input.candidateNativeHandle)
      const exact = (stored: AgentMuxStoredAgentSession): void => {
        if (stored.hostId !== session.hostId || !sameRun(stored.run, input.expectedRun) ||
          !sameNativeHandle(stored.nativeHandle, input.expectedNativeHandle) ||
          stored.nativeConfirmation?.operationId !== current.nativeConfirmation?.operationId ||
          stored.nativeSourceObservation?.observedAt !== input.expectedObservationAt ||
          (selected ? stored.nativeSourceObservation.state !== 'ambiguous' ||
            !stored.nativeSourceObservation.candidates?.some(candidate => sameNativeHandle(candidate, input.candidateNativeHandle))
            : stored.nativeSourceObservation.state !== 'changed' || !targetChanged ||
              !sameNativeHandle(stored.observedNativeHandle, input.candidateNativeHandle))) {
          throw new AgentMuxError('The native candidate changed. Inspect this Session again; its Run and raw input remain available.', 'AGENT_NATIVE_CONFIRMATION_STALE')
        }
      }
      exact(current)
      const provider = this.providers.get(current.providerId), epoch = this.connectionEpoch
      if (!provider.discoverNativeSession || !run.pid || run.state.type !== 'running') {
        throw new AgentMuxError('This Run has no reliable current conversation witness. Retry observation; raw input remains available.', 'AGENT_NATIVE_IDENTITY_UNCONFIRMED')
      }
      const discovery = await provider.discoverNativeSession({ processId: run.pid, nativeHandle: input.candidateNativeHandle, command: this.providerLaunch(current, run).command,
        args: this.providerLaunch(current, run).args, env: {}, workspacePath: current.workspacePath, signal: new AbortController().signal })
      const witness = resolveNativeSessionWitness(discovery, selected ? input.candidateNativeHandle : undefined)
      if (!witness || !sameNativeHandle(witness.handle, input.candidateNativeHandle)) {
        throw new AgentMuxError('The displayed native candidate is no longer supported by the original Run witness.', 'AGENT_NATIVE_CONFIRMATION_STALE')
      }
      await witness.assertValid()
      const after = await this.requireCurrentAgentRun(current)
      if (after.pid !== run.pid || after.state.type !== 'running' || epoch !== this.connectionEpoch) {
        throw new AgentMuxError('The original Run observation changed during confirmation.', 'AGENT_NATIVE_CONFIRMATION_STALE')
      }
      await witness.assertValid()
      let next: AgentMuxStoredAgentSession
      try {
        next = await this.registry.update(input.agentSessionId, input.expectedRun, stored => {
          exact(stored)
          const observedAt = Math.max(Date.now(), stored.updatedAt + 1)
          const result: AgentMuxStoredAgentSession = { ...stored, nativeHandle: { ...input.candidateNativeHandle },
            nativeBinding: { source: selected ? 'user-selected' : 'user-confirmed', run: { ...stored.run }, observedAt }, updatedAt: observedAt,
            ...(stored.nativeConfirmation ? { nativeConfirmationHistory: [...(stored.nativeConfirmationHistory ?? []), structuredClone(stored.nativeConfirmation)] } : {}),
            nativeConfirmation: { operationId: input.operationId, run: { ...stored.run }, previousNativeHandle: { ...input.expectedNativeHandle },
              nativeHandle: { ...input.candidateNativeHandle }, observedAt,
              candidateObservedAt: input.expectedObservationAt, basis: selected ? 'run-main-candidate' : 'current-main',
              ...(targetChanged && stored.promptCompletionAdmission?.submissionId ? { previousPromptSubmissionId: stored.promptCompletionAdmission.submissionId } : {}),
              ...(targetChanged && stored.pendingInteraction ? { previousInteraction: structuredClone(stored.pendingInteraction) } : {}) } }
          // Preserve original input operations/receipts and ancestry; remove only old-source authority.
          if (targetChanged) {
            delete result.pendingInteraction
            delete result.terminalPromptReadiness
            delete result.nativePromptPredecessor
            delete result.hookReceipt
            delete result.turnUsage
            delete result.semanticStatus
            delete result.recoveryActivity
          }
          delete result.observedNativeHandle
          if (!selected) delete result.nativeSourceObservation
          return result
        })
      } catch (error) {
        // A readable replacement is still unconfirmed until the Store acknowledges its durability.
        const saved = await this.registry.refresh(input.agentSessionId, input.expectedRun)
        if (saved.nativeConfirmation?.operationId !== input.operationId || !sameNativeHandle(saved.nativeHandle, input.candidateNativeHandle) ||
          !sameNativeHandle(saved.nativeConfirmation.previousNativeHandle, input.expectedNativeHandle)) throw error
        next = this.registry.isDurabilityUnconfirmed(input.agentSessionId)
          ? await this.registry.confirmDurability(input.agentSessionId, input.expectedRun) : saved
      }
      if (targetChanged) {
        this.cancelPromptRenderObservation(current, 'interaction-response')
        this.promptSubmission.cancelReadiness(input.agentSessionId)
        this.screenEvidence.discard(input.agentSessionId)
        this.hookNativeWitnesses.delete(current.run.runId)
        this.hookTurnPhases.delete(current.run.runId)
        this.nativeCurrentActivities.delete(input.agentSessionId)
        if (this.hookIngressObservations.get(input.agentSessionId)?.code === 'AGENT_NATIVE_ACTIVITY_UNAVAILABLE') {
          this.hookIngressObservations.delete(input.agentSessionId)
        }
      }
      this.publishSession(next)
      await this.ensureNativeStatusObservation(next)
      return { session: this.projectSession(next), confirmation: structuredClone(next.nativeConfirmation!), persisted: true, current: true }
    }, { kind: 'semantic', bytes: null, work: 'native-confirmation' })
  }

  async sessionTimeline(agentSessionId: string): Promise<AgentTimelineSnapshot> {
    return await this.withSessionRecordRead(agentSessionId, async () => {
      const descriptor = await this.historyDescriptor(agentSessionId)
      return { ...await this.store.loadTimeline(agentSessionId), sourceHostId: descriptor.hostId }
    })
  }

  /** Current-head callers cannot interpret a missing body as an absent original. */
  private async readCurrentCapturedRecord(agentSessionId: string, recordId: string) {
    const record = (await this.store.readCapturedHistory(agentSessionId, { recordId })).records[0]
    if (record?.item === null) throw new AgentMuxError('The current captured record body is unavailable. Retain its original input and source.', 'AGENT_SESSION_HISTORY_CAPTURE_UNCONFIRMED')
    return record
  }

  /** Query the original semantic Host's retained history; no Runtime connection or input authority. */
  async readAgentSessionHistory(input: AgentSessionHistoryReadInput, options: { signal?: AbortSignal } = {}): Promise<AgentSessionHistoryReadPage> {
    return await this.withSessionRecordRead(input.agentSessionId, async () => {
      // The receiver is already the selected semantic Host. Its route-local namespace
      // is distinct from the execution Host retained in its own durable descriptor.
      const descriptor = input.hostId === 'local' ? await this.historyDescriptor(input.agentSessionId) : undefined
      const page = await readAgentSessionHistory(this, descriptor ? { ...input, hostId: descriptor.hostId } : input,
        { ...options, resolveSource: id => this.historyDescriptor(id), readCapturedHistory: (id, query) => this.store.readCapturedHistory(id, query) })
      return descriptor ? { ...page, hostId: input.hostId } : page
    })
  }

  /** Read or reconcile this exact record, without a Start, Stop or deletion replay. */
  async inspectAgentSessionRecord(value: AgentSessionRecordInput, options: { signal?: AbortSignal } = {}): Promise<AgentSessionRecordInspection> {
    const input = parseAgentSessionRecordInput(value), signal = options.signal
    signal?.throwIfAborted()
    const retired = await this.store.readRetiredAgentSession(input.agentSessionId, signal)
    const active = await this.store.readMetadata(input.agentSessionId)
    if (input.hostId !== 'local' && (retired?.hostId ?? active?.hostId) !== input.hostId) throw new AgentMuxError('The exact record Host is unavailable.', 'UNKNOWN_AGENT_SESSION')
    const base = { hostId: input.hostId, agentSessionId: input.agentSessionId, observedAt: Date.now() }
    if (retired?.recordDeletion) {
      const confirmed = await this.store.confirmRecordDeletion(retired, signal)
      this.releaseSessionRecordReaders(input.agentSessionId)
      this.publishSessionRecordDeletion(confirmed)
      return { ...base, state: 'deleted', receipt: this.sessionRecordDeletionReceipt(input.hostId, confirmed),
        ...(input.operationId === undefined ? {} : { operationIdMatched: input.operationId === confirmed.recordDeletion!.operationId }) }
    }
    if (active) return { ...base, state: 'active' }
    if (!retired) return { ...base, state: 'absent' }
    const pending = await this.store.readLifecycleReservation(input.agentSessionId)
    signal?.throwIfAborted()
    return { ...base, state: 'retired', retiredAt: retired.observedAt,
      retirementRevision: agentSessionRetirementRevision(retired), pendingLifecycle: pending !== null }
  }

  /** Delete only this original AgentMux record; other owners and unsent client content are retained. */
  async deleteAgentSessionRecord(value: AgentSessionRecordDeleteInput, options: { signal?: AbortSignal } = {}): Promise<AgentSessionRecordDeletionReceipt> {
    const input = parseAgentSessionRecordInput(value, true) as AgentSessionRecordDeleteInput, signal = options.signal
    signal?.throwIfAborted()
    const retired = await this.store.readRetiredAgentSession(input.agentSessionId, signal)
    if (!retired || input.hostId !== 'local' && retired.hostId !== input.hostId || retired.observedAt !== input.expectedRetiredAt ||
      agentSessionRetirementRevision(retired) !== input.expectedRetirementRevision) throw new AgentMuxError(
      'The exact original retirement changed. No record was deleted; inspect its current facts.', 'STALE_AGENT_SESSION')
    if (input.continue && !retired.recordDeletion) throw new AgentMuxError(
      'Cleanup requires the confirmed original deletion. Inspect this operation first.', 'AGENT_SESSION_RECORD_UNCONFIRMED')
    const result = await this.store.deleteRecord(retired, input.operationId, signal)
    let record = result.retirement
    this.releaseSessionRecordReaders(input.agentSessionId)
    this.publishSessionRecordDeletion(record)
    // A repeated or lost-reply request does not replay cleanup. Only a new admission or
    // explicit completion of the already confirmed same operation enters these short steps.
    if (result.admitted || input.continue) {
      while (record.recordDeletion!.phase === 'pending') {
        signal?.throwIfAborted()
        record = await this.store.cleanRecord(record, signal)
        await yieldRecordWriter(undefined, signal ? { signal } : undefined)
      }
    }
    if (record.recordDeletion!.phase === 'complete') this.publishSessionRecordDeletion(record)
    return this.sessionRecordDeletionReceipt(input.hostId, record)
  }

  private publishSessionRecordDeletion(retired: import('./agent-session-store.js').AgentMuxRetiredAgentSession): void {
    if (retired.recordDeletion) this.publisher.publish({ type: 'agent-session-record-deleted', agentSessionId: retired.agentSessionId,
      retiredAt: retired.observedAt, recordDeletion: { ...retired.recordDeletion } })
  }

  private sessionRecordDeletionReceipt(hostId: string, retired: import('./agent-session-store.js').AgentMuxRetiredAgentSession): AgentSessionRecordDeletionReceipt {
    if (!retired.recordDeletion) throw new AgentMuxError('The original deletion fact is unavailable.', 'AGENT_SESSION_RECORD_UNCONFIRMED')
    return { hostId, agentSessionId: retired.agentSessionId, retiredAt: retired.observedAt, deletion: { ...retired.recordDeletion }, persistence: 'confirmed' }
  }

  private releaseSessionRecordReaders(agentSessionId: string): void {
    this.conversationReadState.forgetSession(agentSessionId)
    for (const id of this.inputWaitingByRecipient.get(agentSessionId) ?? []) this.inputWaitingContexts.get(id)?.controller.abort()
    for (const resource of this.historyObservationControllers.get(agentSessionId) ?? []) resource.controller.abort(new AgentMuxError('The original AgentMux record was deleted.', 'AGENT_SESSION_RECORD_DELETED'))
    for (const controller of this.providerReads) if (this.providerReadSubjects.get(controller) === agentSessionId) controller.abort(new AgentMuxError('The original AgentMux record was deleted.', 'AGENT_SESSION_RECORD_DELETED'))
  }

  private async assertSessionRecordReadable(agentSessionId: string): Promise<void> {
    if (await this.store.readRecordDeletion(agentSessionId)) {
      this.releaseSessionRecordReaders(agentSessionId)
      deletedAgentSessionRecord(agentSessionId)
    }
  }

  private async withSessionRecordRead<T>(agentSessionId: string, read: () => Promise<T>): Promise<T> {
    await this.assertSessionRecordReadable(agentSessionId)
    let value: T
    try { value = await read() }
    catch (error) {
      // A read can fail after another Core has deleted its old view. Purge only on
      // that committed fact; an unavailable observation keeps healthy cached data.
      // Neither a failed observation nor cleanup may replace the original IO/cancel error.
      try { await this.assertSessionRecordReadable(agentSessionId) } catch { /* Original error owns this response. */ }
      throw error
    }
    await this.assertSessionRecordReadable(agentSessionId)
    return value
  }

  /** Bounded logical captured-body usage at this semantic owner; no Run operation. */
  async readAgentSessionUsage(value: AgentSessionUsageInput, options: { signal?: AbortSignal } = {}): Promise<AgentSessionUsagePage> {
    return await this.withSessionRecordRead(value.agentSessionId, async () => {
      const input = parseAgentSessionUsageInput(value)
      options.signal?.throwIfAborted()
      const source = await this.historyDescriptor(input.agentSessionId, options.signal)
      if (input.hostId !== 'local' && source.hostId !== input.hostId) throw new AgentMuxError('Usage target belongs to another semantic Host.', 'UNKNOWN_AGENT_SESSION')
      const captured = await this.store.readCapturedUsage(input.agentSessionId, input, options.signal)
      options.signal?.throwIfAborted()
      return { hostId: input.hostId, agentSessionId: input.agentSessionId, observedAt: Date.now(),
        lifecycle: { state: source.state, ...(source.retiredAt === undefined ? {} : { retiredAt: source.retiredAt }),
          ...(source.pendingReopen ? { pendingReopen: true as const } : {}) }, captured, unmeasured: SESSION_USAGE_UNMEASURED }
    })
  }

  /** Read this owner's retained startup facts without probing or connecting Runtime. */
  async readAgentStartupDiagnostic(input: { target: AgentStartupDiagnosticExactTarget; includeRaw?: boolean }) {
    if (!input || Object.keys(input).some(key => !['target', 'includeRaw'].includes(key)) || input.includeRaw !== undefined && typeof input.includeRaw !== 'boolean')
      throw new AgentMuxError('Startup diagnostic reading accepts one exact target and explicit material choice.', 'INVALID_CONTROL_REQUEST')
    const target = parseStartupDiagnosticTarget(input.target)
    if (!('logId' in target)) throw new AgentMuxError('An exact startup record is required.', 'INVALID_CONTROL_REQUEST')
    return this.startupDiagnostics.read(target, input.includeRaw === true)
  }
  async findAgentStartupDiagnostics(input: AgentStartupDiagnosticRecentTarget) {
    const target = parseStartupDiagnosticTarget(input)
    if (!('recent' in target)) throw new AgentMuxError('A bounded startup discovery query is required.', 'INVALID_CONTROL_REQUEST')
    return this.startupDiagnostics.read(target)
  }
  async readReadingDiagnostic(target: ReadingDiagnosticExactTarget) {
    const source = this.originalReadingDiagnosticSource()
    return source ? source.read(target) : unavailableDiagnosticEvidence<ReadingDiagnosticExactTarget, ReadingDiagnosticRecord>(target, 'DIAGNOSTIC_EVIDENCE_SOURCE_UNAVAILABLE')
  }
  async findReadingDiagnostics(query: ReadingDiagnosticFindParams): Promise<ReadingDiagnosticFindResult> {
    const source = this.originalReadingDiagnosticSource()
    return source ? source.find(query) : { query, availability: 'unavailable', authority: null, records: [], nextCursor: null,
      coverage: { retainedRecords: null, evictedRecords: null, rejectedRecords: null, examinedRecords: 0, complete: false }, issue: 'source-unavailable' }
  }
  private async observeConversationRead<T extends { sourceHostId: string; window?: { id: string; revision: number; itemCount: number } }>(
    input: ConversationRef, operation: 'latest' | 'changes' | undefined, read: () => Promise<T>): Promise<T> {
    const diagnostic = this.originalReadingDiagnosticSource()?.begin(input)
    diagnostic?.recorder.record({ phase: 'source-read-started', ...(operation ? { operation } : {}) }); diagnostic?.recorder.flush('progress')
    try {
      const page = await read()
      diagnostic?.recorder.record({ phase: 'source-read-completed', ...(operation ? { operation } : {}), sourceHostId: page.sourceHostId,
        ...(page.window ? { windowId: page.window.id, windowRevision: page.window.revision, itemCount: page.window.itemCount } : {}) })
      diagnostic?.recorder.record({ phase: 'consumer-ended' }); diagnostic?.recorder.flush('progress')
      return page
    } catch (error) {
      diagnostic?.recorder.record({ phase: 'source-read-failed', ...(operation ? { operation } : {}), reason: readingDiagnosticFailureReason(error) })
      diagnostic?.recorder.record({ phase: 'consumer-ended' }); diagnostic?.recorder.flush('failure')
      throw error
    } finally { diagnostic?.end() }
  }

  /** One source-qualified timeline over the original native and captured owners. */
  async readAgentConversation(input: ConversationTimelineReadInput, options: ConversationReadOptions = {}): Promise<AgentConversationReadPage> {
    return await this.withSessionRecordRead(input.agentSessionId, async () => {
      return this.observeConversationRead(input, input.cursor || input.record || input.anchor || input.view ? undefined : 'latest', async () => {
        const owner = await this.conversationReader(input, options)
        if (input.anchor) { parseConversationCheckpoint(input.anchor.frontier, input); parseConversationFrontier(input.anchor.frontier.frontier, owner.reference) }
        const anchor = input.anchor ? { ...input.anchor, frontier: { ...input.anchor.frontier, ...owner.reference } } : undefined
        const page = await readUnifiedConversation({ ...input, ...owner.reference, ...(anchor ? { anchor } : {}) }, owner.port)
        return page
      })
    })
  }

  async conversationCheckpoint(input: ConversationCheckpointInput, options: ConversationReadOptions = {}): Promise<ConversationCheckpointPage> {
    return await this.withSessionRecordRead(input.agentSessionId, async () => {
      input = parseConversationCheckpointInput(input)
      const owner = await this.conversationReader(input, options)
      const page = await cutUnifiedConversation(owner.reference, owner.port, input.nativePosition, input.nativeSnapshot)
      return { ...page, hostId: input.hostId, checkpoint: { ...page.checkpoint, hostId: input.hostId } }
    })
  }

  async readConversationChanges(input: ConversationChangesInput, options: ConversationReadOptions = {}): Promise<ConversationChangesPage> {
    // Reject invalid fields before source lookup, as on the public wire.
    parseConversationChangesInput(input)
    return await this.withSessionRecordRead(input.agentSessionId, async () => {
      return this.observeConversationRead(input, 'changes', async () => {
        const owner = await this.conversationReader(input, options)
        parseConversationCheckpoint(input.checkpoint, input)
        parseConversationFrontier(input.checkpoint.frontier, owner.reference)
        if(input.recover){parseConversationCheckpoint(input.recover,input);parseConversationFrontier(input.recover.frontier,owner.reference)}
        if(input.through){parseConversationCheckpoint(input.through,input);parseConversationFrontier(input.through.frontier,owner.reference)}
        const page = await readUnifiedChanges({ ...input, ...owner.reference, checkpoint: { ...input.checkpoint, ...owner.reference }, ...(input.through ? {through:{...input.through,...owner.reference}} : {}) }, owner.port)
        return page
      })
    })
  }

  private nativeSnapshotKey: Promise<string> | undefined
  private async nativeSnapshotSecret(create: boolean): Promise<string> {
    const pending = this.nativeSnapshotKey ??= nativeSnapshotSigningKey(join(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory, 'native-source-snapshots'), create)
    try { return await pending } catch (error) { if (this.nativeSnapshotKey === pending) this.nativeSnapshotKey = undefined; throw error }
  }
  private async conversationSnapshots(input: ConversationSnapshotInput | ConversationSnapshotReleaseInput) {
    const descriptor = await this.historyDescriptor(input.agentSessionId)
    if (input.hostId !== 'local' && input.hostId !== descriptor.hostId) throw new AgentMuxError('The exact original source Host is unavailable.', 'UNKNOWN_AGENT_SESSION')
    const handle = [descriptor.history?.nativeHandle, descriptor.history?.previousNativeHandle].find(handle => handle?.kind === 'provider' && handle.providerId === input.source.providerId && handle.sessionId === input.source.nativeSessionId)
    const secret = await this.nativeSnapshotSecret(false)
    if (handle?.kind !== 'provider' || !handle.transcriptPath || !secret) throw new AgentMuxError('The original native snapshot owner is unavailable.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
    return new NativeSourceSnapshots({ directory: join(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory, 'native-source-snapshots'), secret, agentSessionId: input.agentSessionId, source: input.source, sourcePath: handle.transcriptPath })
  }
  /** Exact source custody metadata, including original receipts after a lost response. */
  async listConversationSnapshots(input: ConversationSnapshotInput): Promise<ConversationSnapshotPage> {
    return await this.withSessionRecordRead(input.agentSessionId, async () => {
      input = parseConversationSnapshotInput(input) as ConversationSnapshotInput
      const store = await this.conversationSnapshots(input); await store.collectAbandoned()
      return { hostId: input.hostId, agentSessionId: input.agentSessionId, source: input.source, ...await store.list(input.after, input.limit ?? 30) }
    })
  }
  async releaseConversationSnapshot(input: ConversationSnapshotReleaseInput): Promise<ConversationSnapshotReleaseResult> {
    input = parseConversationSnapshotInput(input, true) as ConversationSnapshotReleaseInput
    await (await this.conversationSnapshots(input)).releaseReadReference(input.reference)
    return { ...input, released: true }
  }

  /** Release only this temporary read view; original records, cuts and Runs are unchanged. */
  async releaseConversationView(input: ConversationViewReleaseInput): Promise<ConversationViewReleaseResult> {
    input = parseConversationViewReleaseInput(input)
    const descriptor = await this.historyDescriptor(input.agentSessionId)
    if (input.hostId !== 'local' && input.hostId !== descriptor.hostId) throw new AgentMuxError('The exact original conversation Host is unavailable.', 'UNKNOWN_AGENT_SESSION')
    return { hostId: input.hostId, agentSessionId: input.agentSessionId, sourceHostId: descriptor.hostId,
      ...this.conversationReadState.release(input.view, { hostId: descriptor.hostId, agentSessionId: input.agentSessionId }) }
  }

  private async conversationReader(input: ConversationTimelineReadInput | ConversationChangesInput, options: ConversationReadOptions): Promise<{ reference: ConversationRef; port: ConversationReaderPort }> {
    parseConversationRef({ hostId: input.hostId, agentSessionId: input.agentSessionId })
    options.signal?.throwIfAborted()
    let descriptor = await this.historyDescriptor(input.agentSessionId)
    if (input.hostId !== 'local' && input.hostId !== descriptor.hostId) throw new AgentMuxError('The exact original conversation Host is unavailable.', 'UNKNOWN_AGENT_SESSION')
    // Source references stay in this original Core namespace. A client route is
    // external addressing context and never rewrites a source, cut or unit.
    const reference = parseConversationRef({ hostId: descriptor.hostId, agentSessionId: input.agentSessionId })
    const selected = conversationReadNativeSource(input, reference)
    const active = this.activeNativeHistoryBinding(input.agentSessionId, selected)
    if (active && descriptor.history) descriptor = { ...descriptor, history: { ...descriptor.history, nativeHandle: active.handle } }
    const history = descriptor.history
    const matches = (handle: AgentNativeSessionHandle | undefined) => handle?.kind === 'provider' && handle.providerId === selected?.providerId && handle.sessionId === selected.nativeSessionId
    const previous = selected && !matches(history?.nativeHandle) && matches(history?.previousNativeHandle)
    const acceptedViewOnly = input.view && !input.cursor && !('checkpoint' in input) && !input.anchor && !('record' in input && input.record) && !input.nativeSource
    if (selected && !matches(history?.nativeHandle) && !previous && !acceptedViewOnly) throw new AgentMuxError('The exact original native source is not retained by this Session. Its displayed records and Run are unchanged.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
    const sourceOptions = previous ? { nativeSource: 'previous' as const } : {}
    if (previous && history) descriptor = { ...descriptor, history: { ...history, nativeHandle: history.previousNativeHandle! } }
    const source = selected ?? (descriptor.history?.nativeHandle?.kind === 'provider'
      ? { providerId: descriptor.history.nativeHandle.providerId, nativeSessionId: descriptor.history.nativeHandle.sessionId } : undefined)
    return { reference, port: { state: this.conversationReadState, descriptor, nativeRecordAvailable: source ? typeof this.providers.list().find(provider => provider.id === source.providerId)?.readSessionHistoryRecord === 'function' : false, readHostId: input.hostId, ...(options.signal ? { signal: options.signal } : {}),
      captured: async query => {
        let inputJournal: import('./agent-input-conversation.js').AgentInputJournalCut | undefined
        let failure: { code: string; message: string } | undefined
        try { inputJournal = await this.syncInputConversation(input.agentSessionId, options.signal) }
        catch (error) {
          options.signal?.throwIfAborted()
          failure = { code: 'AGENT_INPUT_CONVERSATION_UNCONFIRMED', message: error instanceof Error ? error.message : String(error) }
          // A capture failure cannot move the original input birth past a later
          // sharing cut. Preserve the independently readable journal frontier.
          try { inputJournal = await this.messageQueue.readConversationInputCut(input.agentSessionId) } catch { /* The precise input source gap remains visible. */ }
        }
        const page = await this.store.readCapturedHistory(input.agentSessionId, query)
        return { ...page, stream: { ...page.stream, ...(inputJournal ? { inputJournal } : {}), gaps: [...page.stream.gaps, ...(failure ? [failure] : [])] } }
      },
      nativePage: (cursor, limit) => this.readSessionHistoryPage(input.agentSessionId, { ...sourceOptions, limit, ...(cursor === undefined ? {} : { cursor }), ...(options.signal ? { signal: options.signal } : {}) }, source),
      nativeCheckpoint: async (position, snapshot) => (await this.nativeHistoryChangesPage(input.agentSessionId, { ...sourceOptions,
        ...(position === 'beginning' ? { head: true as const } : { tail: true as const }), ...(snapshot ? { snapshot } : {}), ...(options.signal ? { signal: options.signal } : {}) }, source)).checkpoint,
      nativeChanges: (checkpoint, limit, through, recover) => this.nativeHistoryChangesPage(input.agentSessionId, { ...sourceOptions, checkpoint, limit, ...(through ? {through} : {}), ...(recover ? {recover} : {}), ...(options.signal ? { signal: options.signal } : {}) }, source),
      nativeRecord: (source, id, checkpoint) => this.readConversationNativeRecord(input.agentSessionId, source, id, options.signal, checkpoint ? { nativeSnapshotCursor: checkpoint.cursor } : {}) } }
  }

  /** Exact-record lookup reuses the original Provider binding, resource signer and read lifetime. */
  private async readConversationNativeRecord(agentSessionId: string, source: AgentSessionHistorySource, recordId: string, signal?: AbortSignal,
    invocation: Pick<AgentMuxSessionQuestionReplyInput, 'commandOverride' | 'args' | 'env'> & { turnId?: string; nativeSnapshotCursor?: string } = {}): Promise<AgentSessionHistoryItem> {
    if (this.providerReadsDisposed) throw new AgentMuxError('Conversation reader was disposed.', 'AGENT_SESSION_HISTORY_CANCELLED')
    if (this.providerReads.size >= PROVIDER_READ_MAX_CONCURRENT) throw new AgentMuxError('Conversation reading is busy; retry this exact original record.', 'AGENT_SESSION_HISTORY_BUSY')
    const lifetime = this.providerReadLifetime('history', agentSessionId), { controller, read } = lifetime
    const cancel = () => controller.abort(signal?.reason); signal?.addEventListener('abort', cancel, { once: true })
    try {
      signal?.throwIfAborted()
      const descriptor = await read(this.historyDescriptor(agentSessionId))
      const previous = descriptor.history?.previousNativeHandle
      const sourceOptions = previous?.kind === 'provider' && previous.providerId === source.providerId && previous.sessionId === source.nativeSessionId ? { nativeSource: 'previous' as const } : {}
      const binding = await read(this.nativeHistoryBinding(agentSessionId, { ...invocation, ...sourceOptions }, controller.signal, 'read', source))
      const { session, provider, handle, executorOptions: options } = binding
      if (source.providerId !== session.providerId || source.nativeSessionId !== handle.sessionId) throw new AgentMuxError('The exact native record belongs to another original source.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
      if (!provider.readSessionHistoryRecord) throw new AgentMuxError('This Provider cannot locate the exact recorded version. The original source remains readable.', 'AGENT_SESSION_HISTORY_RECORD_UNSUPPORTED')
      const contentSigningSecret = (await read(this.store.readMetadata(agentSessionId)))?.hookToken
      const nativeSnapshotSecret = invocation.nativeSnapshotCursor?.startsWith('nsc1.') ? await read(this.nativeSnapshotSecret(false)) : undefined
      const originalSource = { providerId: source.providerId, nativeSessionId: source.nativeSessionId }
      const item = await read(provider.readSessionHistoryRecord({ agentSessionId, source: originalSource, recordId, ...(nativeSnapshotSecret ? { nativeSnapshotSecret, nativeSnapshotDirectory: join(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory, 'native-source-snapshots'), nativeSnapshotCursor: invocation.nativeSnapshotCursor! } : {}), ...(invocation.turnId === undefined ? {} : { turnId: invocation.turnId }), signal: controller.signal,
        command: resolveAgentExecutable(options.commandOverride, provider.executable), args: options.args ?? [], env: options.env ?? {}, workspacePath: session.workspacePath,
        ...(contentSigningSecret === undefined ? {} : { contentSigningSecret }), ...(handle.transcriptPath === undefined ? {} : { transcriptPath: handle.transcriptPath }) }))
      await read(binding.assertCurrent())
      const record = normalizeSessionHistoryPage(source, { source, items: [item], nextCursor: null }, 1).items[0]!
      if (record.id !== recordId || invocation.turnId !== undefined && record.turnId !== invocation.turnId) throw new AgentMuxError('The original lookup returned another native record.', 'CONTROL_PROTOCOL_ERROR')
      const adopted = await read(confirmNativeInputAdoption(record, { hostId: binding.sourceHostId, agentSessionId }, originalSource,
        key => this.inspectAgentPromptSubmission(key), controller.signal))
      await this.observeNotificationAdoptions([adopted])
      return adopted
    } finally { signal?.removeEventListener('abort', cancel); lifetime.close() }
  }

  /** A qualified original native record can settle a lost notification ACK without replaying input or consuming Inbox. */
  private async observeNotificationAdoptions(items: readonly AgentSessionHistoryItem[]): Promise<void> {
    for (const item of items) {
      const adoption = item.conversation?.adoptedInput
      if (adoption?.purpose !== 'a2a-notification' || adoption.key.kind !== 'prompt') continue
      try {
        const notice = await this.messageQueue.readNotification(adoption.key.submissionId)
        if (notice && isDeepStrictEqual(notice.key, adoption.key) && (notice.state === 'pending' || notice.state === 'unconfirmed')) await this.messageQueue.recordNotificationResult(notice.notificationId, 'submitted')
      } catch (error) {
        this.publisher.publish({ type: 'agent-error', agentSessionId: adoption.key.agentSessionId, code: 'A2A_NOTIFICATION_OBSERVATION_UNCONFIRMED',
          message: `The native record remains readable; the original notification observation could not be retained. ${error instanceof Error ? error.message : String(error)}`,
          evidence: { source: 'agentmux', run: adoption.key.expectedRun, observedAt: Date.now() } })
      }
    }
  }

  /** Notifications only wake authoritative reads. Each native/captured source keeps its original scope. */
  async observeConversation(input: ConversationWatchInput, listener: (value: ConversationObservation) => void, options: ConversationReadOptions = {}): Promise<ConversationObservationHandle> {
    input = parseConversationWatchInput(input)
    let diagnostic = this.originalReadingDiagnosticSource()?.begin(input)
    diagnostic?.recorder.record({ phase: 'source-watch-opening' }); diagnostic?.recorder.flush('progress')
    const cancelledOpening = () => {
      diagnostic?.recorder.record({ phase: 'source-watch-unavailable', reason: 'cancelled' }); diagnostic?.recorder.flush('failure')
      diagnostic?.recorder.record({ phase: 'source-watch-closed', reason: 'cancelled' }); diagnostic?.recorder.record({ phase: 'consumer-ended', reason: 'cancelled' })
      diagnostic?.recorder.flush('release'); diagnostic?.end(); diagnostic = undefined
    }
    options.signal?.addEventListener('abort', cancelledOpening, { once: true })
    if (options.signal?.aborted) cancelledOpening()
    let owner: Awaited<ReturnType<AgentMuxClient['conversationReader']>>
    try { owner = await this.conversationReader(input, options) }
    catch (error) {
      diagnostic?.recorder.record({ phase: 'source-watch-unavailable', reason: readingDiagnosticFailureReason(error) }); diagnostic?.recorder.flush('failure')
      diagnostic?.recorder.record({ phase: 'source-watch-closed', reason: 'disposed' }); diagnostic?.recorder.record({ phase: 'consumer-ended', reason: 'disposed' })
      diagnostic?.recorder.flush('release'); diagnostic?.end()
      throw error
    } finally { options.signal?.removeEventListener('abort', cancelledOpening) }
    const ref = owner.reference
    const controller = new AbortController(), resources = this.historyObservationControllers.get(input.agentSessionId) ?? new Set<NativeHistoryObservationResource>()
    const resource: NativeHistoryObservationResource = { controller, binding: null }
    resources.add(resource); this.historyObservationControllers.set(input.agentSessionId, resources)
    let native: AgentSessionHistoryObservationHandle | undefined, opening: import('./conversation-changes.js').ConversationWatchOpening | undefined
    let pendingCaptured = false, pendingNative: AgentSessionHistoryObservation | undefined
    let nativeFailure: { error: unknown } | undefined, unsubscribe = () => {}, nativeEnded = () => {}, disposed = false
    let onNative = (value: AgentSessionHistoryObservation): void => { pendingNative = value }
    const emit = (value: ConversationObservation): void => {
      if (!opening || controller.signal.aborted) return
      diagnostic?.recorder.record({ phase: value.kind === 'invalidated' ? 'source-invalidated' : 'source-watch-unavailable', sourceHostId: ref.hostId,
        sourceKind: value.source.kind, ...(value.source.kind === 'native' ? { nativeSource: { providerId: value.source.providerId, nativeSessionId: value.source.nativeSessionId } } : {}),
        ...(value.kind === 'unavailable' ? { reason: readingDiagnosticFailureReason({ code: value.code }) } : {}) })
      diagnostic?.recorder.flush(value.kind === 'unavailable' ? 'failure' : 'progress')
      try { listener(parseConversationObservation({ ...value, hostId: input.hostId }, opening)) } catch { /* Read callbacks cannot gate the original Agent. */ }
    }
    const captured = () => {
      if (!opening) { pendingCaptured = true; return }
      const source = opening.scope.sources.find(s => s.kind === 'captured')
      if (source) emit({ ...ref, sourceHostId: ref.hostId, source, kind: 'invalidated' })
    }
    const dispose = () => {
      if (disposed) return
      disposed = true; unsubscribe(); native?.closed?.removeEventListener('abort', nativeEnded); native?.dispose()
      diagnostic?.recorder.record({ phase: 'source-watch-closed', reason: 'disposed', sourceHostId: ref.hostId })
      diagnostic?.recorder.record({ phase: 'consumer-ended', reason: 'disposed' })
      diagnostic?.recorder.flush('release'); diagnostic?.end()
      options.signal?.removeEventListener('abort', dispose); resources.delete(resource)
      if (!resources.size) this.historyObservationControllers.delete(input.agentSessionId)
      if (!controller.signal.aborted) controller.abort(new AgentMuxError('This conversation reader was released.', 'AGENT_SESSION_HISTORY_CANCELLED'))
    }
    controller.signal.addEventListener('abort', dispose, { once: true }); options.signal?.addEventListener('abort', dispose, { once: true })
    unsubscribe = this.publisher.onConversationSourceEvent(input.agentSessionId, captured)
    try {
      options.signal?.throwIfAborted()
      // A fresh observation establishes current-source intent before freezing its
      // cut. Its existing native resource owns any unsaved discovery witness.
      // A view-qualified observation instead keeps the accepted original scope.
      if (!input.view) {
        try { native = await this.observeSessionHistory(input.agentSessionId, value => onNative(value), { signal: controller.signal }) }
        catch (error) { controller.signal.throwIfAborted(); nativeFailure = { error } }
        owner = await this.conversationReader(input, { signal: controller.signal })
      }
      const cut = await cutUnifiedConversation(ref, owner.port)
      const scope = input.view ? this.conversationReadState.scope(input.view, ref, cut.scope) : cut.scope
      opening = parseConversationWatchOpening({ hostId: input.hostId, agentSessionId: input.agentSessionId, sourceHostId: ref.hostId, scope,
        coverage: cut.coverage.filter(value => scope.sources.some(source => isDeepStrictEqual(source, value.source))) }, input)
      const source = opening.scope.sources.find(s => s.kind === 'native')
      if (source?.kind === 'native') {
        const checkpointCoverage = opening.coverage
        let observationFailureReported = false
        const unavailable = (code: string, message: string) => {
          observationFailureReported = true
          // The opening includes failures that happened before it was returned.
          // Keep other sources and their checkpoint coverage intact.
          opening = { ...opening!, coverage: checkpointCoverage.map(value => isDeepStrictEqual(value.source, source)
            ? { ...value, current: code.includes('UNSUPPORTED') ? 'unsupported' : 'unavailable', gaps: [...value.gaps, { code, message }] } : value) }
          emit({ ...ref, sourceHostId: ref.hostId, source, kind: 'unavailable', code, message })
        }
        try {
          onNative = (observation: AgentSessionHistoryObservation) => {
            if (observation.source && (observation.source.providerId !== source.providerId || observation.source.nativeSessionId !== source.nativeSessionId)) return
            if (observation.kind === 'unavailable') unavailable(observation.code, observation.message)
            else emit({ ...ref, sourceHostId: ref.hostId, source, kind: observation.kind })
          }
          if (nativeFailure) throw nativeFailure.error
          if (!native) native = await this.observeSessionHistory(input.agentSessionId, onNative, { signal: controller.signal, ...(owner.port.descriptor.history?.nativeHandle?.kind === 'provider' &&
            source.nativeSessionId === owner.port.descriptor.history.previousNativeHandle?.sessionId ? { nativeSource: 'previous' as const } : {}) })
          if (native.source.providerId !== source.providerId || native.source.nativeSessionId !== source.nativeSessionId) {
            native.dispose(); native = undefined
            throw new AgentMuxError('The native observation resolved another source. Its accepted scope and records are retained; explicitly refresh to inspect the current source.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
          }
          nativeEnded = () => {
            // Resource closure alone does not prove that the accepted source changed.
            // Keep any original failure already supplied by this exact observation.
            if (!observationFailureReported) unavailable('AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE',
              'The original native observation ended; its scope is retained and captured changes remain readable.')
          }
          native.closed?.addEventListener('abort', nativeEnded, { once: true })
          if (native.closed?.aborted) nativeEnded()
          if (pendingNative) onNative(pendingNative)
        } catch (error) {
          controller.signal.throwIfAborted()
          // Acquisition may close after reporting its original failure, before
          // returning a handle. Its release reason cannot overwrite that fact.
          if (nativeFailure && pendingNative?.kind === 'unavailable') onNative(pendingNative)
          if (!observationFailureReported) unavailable(error instanceof AgentMuxError ? error.code : 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE', error instanceof Error ? error.message : 'Native observation is unavailable; explicit reading remains available.')
        }
      }
      if (pendingCaptured) captured()
      controller.signal.throwIfAborted()
      diagnostic?.recorder.record({ phase: 'source-watch-opened', sourceHostId: ref.hostId }); diagnostic?.recorder.flush('progress')
      return { ...opening, hostId: input.hostId, closed: controller.signal, dispose }
    } catch (error) { dispose(); throw error }
  }

  /** Discover bounded retained sources without connecting to or controlling Runtime. */
  async sessionHistorySources(options: import('./types.js').AgentSessionHistorySourcesOptions = {}): Promise<AgentSessionHistoryDescriptor[]> {
    return await loadSessionHistorySources(this.store, options)
  }

  /** Original durable source contributions, independent of Native connection or any Run control. */
  storageRecoverySources(): RecoverySource[] {
    const root = this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory
    return [this.nativeCreationAdmission().storageRecoverySource(), coreJournalRecoverySource('core.journals', ['agent-execution', 'execution-helpers', 'terminal-recoveries', 'run-control-operations',
      'delivery-attempts', 'native-source-snapshots', 'agent-timelines'].map(name => join(root, name))),
      this.messageQueue.storageRecoverySource(),
      { id: 'provider.native', subscribe: changed => this.publisher.onStatusEvent(event => {
          if (event.type === 'agent-session' || event.type === 'agent-session-record-deleted' || event.type === 'run-removed') changed()
        }), capture: async directory => {
        const members: RecoverySourceMember[] = [], gaps: RecoveryGap[] = []
        for (const descriptor of await this.sessionHistorySources()) {
          if (descriptor.state === 'deleted') continue
          const id = descriptor.agentSessionId, history = descriptor.history, handle = history?.nativeHandle
          if (descriptor.hostId !== 'local') { gaps.push({ sourceId: 'provider.native', memberId: id, code: 'RECOVERY_REMOTE_SOURCE_UNAVAILABLE' }); continue }
          if (!history || handle?.kind !== 'provider') { gaps.push({ sourceId: 'provider.native', memberId: id, code: 'RECOVERY_NATIVE_LOCATOR_UNAVAILABLE' }); continue }
          try {
            const provider = this.providers.get(history.providerId), options = await this.sessionExecutorOptions<AgentSessionHistoryPageOptions>(history, {}, id)
            const context = { agentSessionId: id, source: { providerId: history.providerId, nativeSessionId: handle.sessionId },
              workspacePath: history.workspacePath, command: resolveAgentExecutable(options.commandOverride, provider.executable),
              args: options.args ?? [], env: options.env ?? {}, limit: 1, signal: new AbortController().signal,
              ...(handle.transcriptPath ? { transcriptPath: handle.transcriptPath } : {}) }
            const cohort: Awaited<ReturnType<NonNullable<AgentProvider['recoveryFiles']>>> = provider.recoveryFiles ? await provider.recoveryFiles(context) : { files: handle.transcriptPath ?
              [{ id: 'retained-transcript', path: handle.transcriptPath, format: 'file' as const }] : [], gaps: ['RECOVERY_NATIVE_COHORT_UNQUALIFIED'] }
            for (const code of cohort.gaps) gaps.push({ sourceId: 'provider.native', memberId: id, code })
            for (const native of cohort.files) {
              const memberId = JSON.stringify([id, native.id]), file = join(directory, recoveryDigest(memberId))
              try {
                if (native.format === 'sqlite') await snapshotRecoverySqlite(native.path, file)
                const revision = native.format === 'sqlite' ? undefined : await snapshotRecoveryFile(native.path, file)
                members.push({ id: memberId, target: native.path, file, kind: 'file', capturedAt: Date.now(), ...(revision ? { revision } : {}) })
              } catch (error) { gaps.push({ sourceId: 'provider.native', memberId, code: (error as NodeJS.ErrnoException).code ?? 'RECOVERY_NATIVE_SOURCE_UNAVAILABLE' }) }
            }
            try { await cohort.assertCurrent?.() }
            catch (error) {
              for (let index = members.length - 1; index >= 0; index--) if (JSON.parse(members[index]!.id)[0] === id) members.splice(index, 1)
              throw error
            }
          } catch (error) { gaps.push({ sourceId: 'provider.native', memberId: id, code: (error as NodeJS.ErrnoException).code ?? 'RECOVERY_NATIVE_SOURCE_UNAVAILABLE' }) }
        }
        return { revision: recoveryDigest(JSON.stringify(members.map(member => [member.id, member.capturedAt]))), members, gaps }
      } }]
  }

  /** Discover native persisted conversations without requiring a Run, installing hooks or starting input. */
  async listNativeAgentSessions(input: { providerId: AgentProviderId; workspacePath?: string; env?: Readonly<Record<string, string>> }): Promise<AgentNativeSessionCatalog> {
    const provider = this.providers.get(input.providerId), capabilities = structuredClone(provider.catalog.capabilities)
    if (!provider.listNativeSessions) return { providerId: provider.id, capabilities, availability: 'unsupported', sessions: [], issues: [] }
    const env = { ...input.env }, workspacePath = input.workspacePath
    const entries = (value: Readonly<Record<string, string | undefined>>) => Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    // Inherited values qualify the original source, but remain Provider fallbacks rather than explicit overrides.
    const key = JSON.stringify([workspacePath ?? null, entries(env), entries(process.env)])
    let reads = this.nativeSessionCatalogReads.get(provider)
    if (!reads) { reads = new Map(); this.nativeSessionCatalogReads.set(provider, reads) }
    let pending = reads.get(key)
    if (!pending) {
      pending = (async () => await provider.listNativeSessions!({ ...(workspacePath === undefined ? {} : { workspacePath }),
        env, signal: new AbortController().signal }))().finally(() => {
        if (reads.get(key) === pending) reads.delete(key)
      })
      reads.set(key, pending)
    }
    const catalog = structuredClone(await pending)
    try {
      const managed = await this.managedNativeIndex()
      for (const entry of catalog.sessions) {
        const matches = managed.get(JSON.stringify([entry.source.nativeHandle.providerId, entry.source.nativeHandle.sessionId])) ?? []
        if (matches.length === 1) entry.managed = matches[0]!
        else if (matches.length > 1) catalog.issues.push({ code: 'AGENT_NATIVE_SESSION_AMBIGUOUS',
          message: `Native conversation ${entry.source.nativeHandle.sessionId} belongs to several Core Sessions: ${matches.map(match => match.agentSessionId).join(', ')}. Inspect their original identities before continuing.` })
      }
    } catch (error) { catalog.issues.push(nativeCatalogIssue(error)) }
    return { ...catalog, capabilities }
  }

  /** Preview original native history before Resume, without reserving, importing or starting an Agent. */
  async readNativeAgentHistory(input: AgentNativeHistoryReadOptions): Promise<AgentProviderSessionHistoryPage> {
    const native = parseAgentNativeResumeSource(input.source), limit = input.limit ?? 30
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      (input.cursor !== undefined && (typeof input.cursor !== 'string' || !input.cursor || input.cursor.length > 16_384)) ||
      (input.signal !== undefined && !(input.signal instanceof AbortSignal))) {
      throw new AgentMuxError('Native history needs a limit from 1 to 100 and an opaque cursor.', 'INVALID_AGENT_SESSION_HISTORY_OPTIONS')
    }
    input.signal?.throwIfAborted()
    const provider = this.providers.get(native.nativeHandle.providerId)
    if (!provider.assertNativeResumeSource || !provider.readSessionHistoryPage) throw new AgentMuxError(
      'This Provider does not expose exact persisted conversation history.', 'AGENT_SESSION_HISTORY_UNSUPPORTED')
    const lifetime = this.providerReadLifetime('history'), { controller, read } = lifetime
    const cancel = (): void => controller.abort(input.signal?.reason)
    input.signal?.addEventListener('abort', cancel, { once: true })
    try {
      const env = input.env ?? {}, source = { providerId: provider.id, nativeSessionId: native.nativeHandle.sessionId }
      const assertSource = () => provider.assertNativeResumeSource!({ source: native, workspacePath: native.workspacePath,
        env, signal: controller.signal })
      await read(assertSource())
      const page = await read(provider.readSessionHistoryPage({ source, limit, signal: controller.signal,
        command: resolveAgentExecutable(input.commandOverride, provider.executable), args: input.args ?? [], env,
        workspacePath: native.workspacePath,
        ...(native.nativeHandle.transcriptPath === undefined ? {} : { transcriptPath: native.nativeHandle.transcriptPath }),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }) }))
      controller.signal.throwIfAborted()
      await read(assertSource())
      return normalizeSessionHistoryPage(source, page, limit)
    } finally {
      input.signal?.removeEventListener('abort', cancel)
      lifetime.close()
    }
  }

  /** Read only a Provider-recorded exact resource before adoption; no caller reference grants a file path. */
  async readNativeAgentHistoryResource(input: AgentNativeHistoryResourceReadOptions): Promise<AgentProviderSessionHistoryResourceReadResult> {
    const native = parseAgentNativeResumeSource(input.nativeSource)
    const { nativeSource: _nativeSource, ...resource } = input
    const request = parseSessionHistoryResourceOptions(resource)
    const source = { providerId: native.nativeHandle.providerId, nativeSessionId: native.nativeHandle.sessionId }
    if (request.source.providerId !== source.providerId || request.source.nativeSessionId !== source.nativeSessionId) throw new AgentMuxError(
      'This resource belongs to another native conversation.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
    request.signal?.throwIfAborted()
    const provider = this.providers.get(source.providerId)
    if (!provider.assertNativeResumeSource || !provider.readSessionHistoryPage) throw new AgentMuxError(
      'This Provider does not expose exact persisted conversation history.', 'AGENT_SESSION_HISTORY_UNSUPPORTED')
    const lifetime = this.providerReadLifetime('history'), { controller, read } = lifetime
    const cancel = (): void => controller.abort(request.signal?.reason)
    request.signal?.addEventListener('abort', cancel, { once: true })
    try {
      const env = request.env ?? {}, context = { source, signal: controller.signal,
        command: resolveAgentExecutable(request.commandOverride, provider.executable), args: request.args ?? [], env,
        workspacePath: native.workspacePath,
        ...(native.nativeHandle.transcriptPath === undefined ? {} : { transcriptPath: native.nativeHandle.transcriptPath }) }
      const assertSource = () => provider.assertNativeResumeSource!({ source: native, workspacePath: native.workspacePath,
        env, signal: controller.signal })
      await read(assertSource())
      const identity = { source, recordId: request.recordId, partIndex: request.partIndex,
        ...(request.turnId === undefined ? {} : { turnId: request.turnId }), reference: request.expectedReference }
      const locateRecord = async () => {
        if (provider.readSessionHistoryRecord) {
          const item = await read(provider.readSessionHistoryRecord({ ...context, recordId: request.recordId,
            ...(request.turnId === undefined ? {} : { turnId: request.turnId }) }))
          return normalizeSessionHistoryPage(source, { source, items: [item], nextCursor: null }, 1).items[0]!
        }
        let cursor: string | undefined
        for (;;) {
          const page = normalizeSessionHistoryPage(source, await read(provider.readSessionHistoryPage!({ ...context, limit: 100,
            ...(cursor === undefined ? {} : { cursor }) })), 100)
          const item = page.items.find(item => item.id === request.recordId && item.turnId === request.turnId)
          if (item) return item
          if (!page.nextCursor) throw new AgentMuxError('The exact native record is unavailable.', 'UNKNOWN_AGENT_SESSION_HISTORY_RECORD')
          if (page.nextCursor === cursor) throw new AgentMuxError('The Provider did not advance the exact-record read.', 'INVALID_AGENT_SESSION_HISTORY_PAGE')
          cursor = page.nextCursor
        }
      }
      if (isNativeContentReference(request.expectedReference)) {
        let authorizedReference = request.expectedReference
        let originalKind: AgentSessionHistoryItem['kind'] | undefined
        if (request.markdownImage || nativeContentNeedsRevalidation(request.expectedReference)) {
          const item = await locateRecord(), part = item.contentParts[request.partIndex]
          if (item.id !== request.recordId || item.turnId !== request.turnId || part?.kind !== 'resource' || part.resourceType !== 'text') {
            throw new AgentMuxError('The exact native content part changed.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
          }
          revalidateNativeContentReference(request.expectedReference, part.reference)
          authorizedReference = part.reference
          originalKind = item.kind
        }
        const result = await read(readNativeContentResource(context, { ...request, expectedReference: authorizedReference }, originalKind))
        await read(assertSource())
        return { ...identity, result: result.status === 'fragment' && authorizedReference !== request.expectedReference
          ? { ...result, continuationReference: authorizedReference } : result }
      }
      if (request.offsetBytes !== undefined) throw new AgentMuxError('Binary resources do not accept a text-content offset.', 'INVALID_AGENT_SESSION_HISTORY_RESOURCE')
      const item = await locateRecord(), part = item.contentParts[request.partIndex]
      if (item.id !== request.recordId || request.turnId !== undefined && item.turnId !== request.turnId)
        throw new AgentMuxError('The native lookup returned another record.', 'UNKNOWN_AGENT_SESSION_HISTORY_RECORD')
      if (request.markdownImage) {
        await read(assertSource())
        const result = await read(readRecordedMarkdownImage(part, request, request.maxBytes ?? SESSION_HISTORY_IMAGE_MAX_BYTES, controller.signal, item.kind))
        await read(assertSource())
        return { ...identity, result }
      }
      if (part?.kind !== 'resource' || part.resourceType !== (request.representation === 'file' ? 'file' : 'image') || part.reference !== request.expectedReference) {
        throw new AgentMuxError('The exact recorded resource changed or has another type.', 'AGENT_SESSION_HISTORY_RESOURCE_MISMATCH')
      }
      await read(assertSource())
      const result = await read(request.representation === 'file'
        ? readRecordedFile(part.reference, request.maxBytes ?? SESSION_HISTORY_IMAGE_MAX_BYTES, controller.signal, part.label)
        : readRecordedImage(part.reference, request.maxBytes ?? SESSION_HISTORY_IMAGE_MAX_BYTES, controller.signal))
      await read(assertSource())
      return { ...identity, ...(part.label === undefined ? {} : { label: part.label }), result }
    } finally {
      request.signal?.removeEventListener('abort', cancel)
      lifetime.close()
    }
  }

  private async managedNativeSessions(source: AgentNativeResumeSource): Promise<Array<NonNullable<AgentNativeSessionCandidate['managed']>>> {
    return (await this.managedNativeIndex()).get(JSON.stringify([source.nativeHandle.providerId, source.nativeHandle.sessionId])) ?? []
  }

  private async managedNativeIndex(): Promise<Map<string, Array<NonNullable<AgentNativeSessionCandidate['managed']>>>> {
    const [active, retired] = await Promise.all([loadAgentSessionMetadata(this.store), this.store.loadRetiredAgentSessions()])
    const index = new Map<string, Array<NonNullable<AgentNativeSessionCandidate['managed']>>>()
    const append = (handle: AgentNativeSessionHandle | undefined, managed: NonNullable<AgentNativeSessionCandidate['managed']>): void => {
      if (handle?.kind !== 'provider') return
      const key = JSON.stringify([handle.providerId, handle.sessionId]), bindings = index.get(key) ?? []
      bindings.push(managed); index.set(key, bindings)
    }
    for (const session of active) if (session.hostId === 'local') {
      const binding = { agentSessionId: session.agentSessionId, executorId: session.executorId, run: { ...session.run }, state: 'active' as const }
      append(session.nativeHandle, binding)
      // A witnessed source change still belongs to this original active Run.
      // Unconfirmed semantic rebinding never authorizes cloning that conversation.
      if (session.nativeSourceObservation?.state === 'changed' && !sameNativeHandle(session.nativeHandle, session.observedNativeHandle)) {
        append(session.observedNativeHandle, binding)
      }
      for (const candidate of session.nativeSourceObservation?.candidates ?? []) {
        if (!sameNativeHandle(candidate, session.nativeHandle)) append(candidate, binding)
      }
    }
    for (const session of retired) if (session.hostId === 'local' && session.history && !session.recordDeletion) append(session.history.nativeHandle, { agentSessionId: session.agentSessionId,
      executorId: session.history.executorId, run: { ...session.run }, state: 'retired', retiredAt: session.observedAt })
    return index
  }

  private async historyDescriptor(agentSessionId: string, signal?: AbortSignal): Promise<AgentSessionHistoryDescriptor & { state: 'active' | 'retired' }> {
    const descriptor = await this.store.readHistorySource(agentSessionId, signal)
    if (!descriptor) throw new AgentMuxError(`Unknown Agent Session: ${agentSessionId}`, 'UNKNOWN_AGENT_SESSION')
    if (descriptor.state === 'deleted') deletedAgentSessionRecord(agentSessionId)
    return { ...descriptor, state: descriptor.state }
  }

  /** Resolve private launch/read configuration on its executing Host, never through a client projection. */
  private async sessionExecutorOptions<T extends Pick<AgentSessionHistoryPageOptions, 'commandOverride' | 'args' | 'env'>>(
    session: Pick<AgentMuxStoredAgentSession, 'executorId' | 'providerId' | 'creation' | 'executorInvocation'>, input: T, historyAgentSessionId?: string
  ): Promise<T> {
    const explicit = input.commandOverride !== undefined || input.args !== undefined || input.env !== undefined
    const targetOwned = session.creation?.executorRevision !== undefined
    if (!targetOwned && session.creation?.executorInvocationDigest && (!explicit || historyAgentSessionId !== undefined)) {
      let value = session.executorInvocation
      if (value === undefined && historyAgentSessionId !== undefined) {
        value = await this.store.readExecutorInvocation(historyAgentSessionId)
      }
      const original = readExecutorInvocation(session, value)!
      return { ...input, commandOverride: original.options.commandOverride, args: original.options.args, env: original.options.env } as T
    }
    // Native reading retains its Provider source independently of an unrelated
    // Executor registry. Host-owned creation authority survives retirement in
    // history metadata and still resolves its original private configuration.
    if (!targetOwned && (explicit || historyAgentSessionId !== undefined)) return input
    let config: AgentExecutorConfig
    if (!targetOwned && this.sessionExecutorConfiguration) {
      config = await this.sessionExecutorConfiguration(session.executorId)
    } else {
      if (!this.hostExecutorOwner) {
        if (targetOwned) throw new AgentMuxError('The target Executor owner is unavailable. The original Session and Run are retained; restore its Host configuration.', 'CONTROL_UNAVAILABLE')
        return input
      }
      config = (await this.hostExecutorOwner.readConfiguration(session.executorId)).config
    }
    if (config.providerId !== session.providerId) throw new AgentMuxError('The target Executor Provider differs from the retained Session. Its original native identity and Run are retained.', 'EXECUTOR_PROVIDER_CONFLICT')
    return { ...input, commandOverride: config.command, args: config.args, env: config.env }
  }

  private activeNativeHistoryBinding(agentSessionId: string, source?: AgentSessionHistorySource): NativeHistoryBinding | undefined {
    // A failed save is not permission to make observation and Page read different sources.
    // The witness belongs to the existing Consumer resource, never a Session source cache.
    const resources = [...(this.historyObservationControllers.get(agentSessionId) ?? [])]
      .filter(resource => !resource.controller.signal.aborted && resource.binding?.transient &&
        (!source || resource.binding.handle.providerId === source.providerId && resource.binding.handle.sessionId === source.nativeSessionId))
    if (!resources.length) return
    const first = resources[0]!, binding = first.binding!
    if (resources.some(resource => !sameNativeHandle(resource.binding!.handle, binding.handle))) {
      throw new AgentMuxError('Current history observations disagree. The existing window is retained; refresh its source.',
        'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
    }
    const assertCurrent = async (): Promise<void> => {
      if (first.controller.signal.aborted || first.binding !== binding) {
        throw new AgentMuxError('The temporary history observation was released. Refresh its source.',
          'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
      }
      await binding.assertCurrent()
    }
    return { ...binding, assertCurrent }
  }

  /** Resolve current-source intent once; ordinary durable history remains independent of Runtime. */
  private async nativeHistoryBinding(
    agentSessionId: string,
    options: AgentSessionHistoryPageOptions,
    signal: AbortSignal,
    purpose: 'read' | 'observe',
    source?: AgentSessionHistorySource
  ): Promise<NativeHistoryBinding> {
    if (purpose === 'read' && !options.refreshNativeSource && !options.nativeSource) {
      const active = this.activeNativeHistoryBinding(agentSessionId, source)
      if (active) {
        const executorOptions = await this.sessionExecutorOptions(active.session, options, agentSessionId)
        signal.throwIfAborted(); await active.assertCurrent(); signal.throwIfAborted()
        return { ...active, executorOptions }
      }
    }
    const descriptor = await this.historyDescriptor(agentSessionId)
    if (options.cursor === undefined && this.registry.has(agentSessionId)) this.hookNativeWitnesses.delete(this.registry.get(agentSessionId).run.runId)
    const session = descriptor.history
    if (!session) throw new AgentMuxError('No native history locator was retained for this Session.', 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
    const executorOptions = await this.sessionExecutorOptions(session, options, agentSessionId)
    const provider = this.providers.get(session.providerId)
    if (purpose === 'read' ? !provider.readSessionHistoryPage : !provider.observeSessionHistory) {
      throw new AgentMuxError('This Provider does not support this native history operation. Explicit reading remains available when supported.',
        purpose === 'read' ? 'AGENT_SESSION_HISTORY_UNSUPPORTED' : 'AGENT_SESSION_HISTORY_OBSERVATION_UNSUPPORTED')
    }
    const retained = options.nativeSource === 'previous' ? session.previousNativeHandle : session.nativeHandle
    if (options.nativeSource === 'previous' && !retained) throw new AgentMuxError('This Session has no previous confirmed native source.', 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
    if (retained !== undefined && (retained.kind !== 'provider' || retained.providerId !== session.providerId)) {
      throw new AgentMuxError('The retained locator does not belong to this Provider history.',
        'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
    }
    if (source && (retained?.providerId !== source.providerId || retained.sessionId !== source.nativeSessionId)) {
      throw new AgentMuxError('The exact original native source is no longer retained. Its accepted records and Run are unchanged.',
        'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
    }
    let handle = retained
    let transient = false
    let original: AgentMuxStoredAgentSession | undefined
    let sharedOwner: AgentMuxStoredAgentSession | undefined
    let assertWitness: (() => Promise<void>) | undefined
    let strictWitness: (() => Promise<void>) | undefined
    const retainedAvailable = retained?.kind === 'provider' && retained.providerId === session.providerId
    const wantsCurrent = !source && !options.nativeSource && (handle === undefined || purpose === 'observe' || options.refreshNativeSource === true)
    const canDiscover = descriptor.state === 'active' && descriptor.hostId === 'local' && this.connected &&
      this.kernel.isConnected() && provider.discoverNativeSession !== undefined
    if (options.requireCurrentSource && !canDiscover) throw new AgentMuxError('This read cannot confirm the current native source. The retained history and healthy Agent input remain available.', 'AGENT_CURRENT_NATIVE_SOURCE_UNCONFIRMED')
    if (wantsCurrent && !canDiscover && handle === undefined) {
      throw new AgentMuxError('The native identity is not yet confirmed. Refresh can retry; the original Run is kept.',
        'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
    }
    if (wantsCurrent && canDiscover) {
      const epoch = this.connectionEpoch
      original = (await this.store.readMetadata(agentSessionId)) ?? undefined
      if (!original || original.hostId !== descriptor.hostId || original.providerId !== session.providerId ||
        original.workspacePath !== session.workspacePath || !sameNativeHandle(original.nativeHandle, retained)) {
        throw new AgentMuxError('The native Session binding changed before discovery.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
      }
      const expected = original
      const checkStored = async (): Promise<AgentMuxStoredAgentSession> => {
        signal.throwIfAborted()
        const current = await this.store.readMetadata(agentSessionId)
        if (sharedOwner) {
          const owner = await this.store.readMetadata(sharedOwner.agentSessionId)
          if (!owner || owner.hostId !== sharedOwner.hostId || owner.providerId !== sharedOwner.providerId ||
            owner.workspacePath !== sharedOwner.workspacePath || owner.createdAt !== sharedOwner.createdAt ||
            !sameRun(owner.run, sharedOwner.run) || !sameNativeHandle(owner.nativeHandle, sharedOwner.nativeHandle)) {
            throw new AgentMuxError('The shared native history owner changed. Refresh its current source; existing records and input are kept.',
              'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
          }
        }
        if (!current || current.hostId !== expected.hostId || !sameRun(current.run, expected.run) ||
          current.providerId !== expected.providerId || current.workspacePath !== expected.workspacePath ||
          (!sameNativeHandle(current.nativeHandle, retained) && !sameNativeHandle(current.nativeHandle, handle))) {
          throw new AgentMuxError('The original Session or native identity changed during discovery.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
        }
        return current
      }
      const diagnose = (message: string, identityUnconfirmed = false, persistenceFailure?: string): void => this.publisher.publish({ type: 'agent-error', agentSessionId,
        code: persistenceFailure === undefined ? 'AGENT_NATIVE_SOURCE_UNCONFIRMED' : 'AGENT_NATIVE_IDENTITY_PERSIST_FAILED',
        message: persistenceFailure !== undefined
          ? `Saving the unconfirmed native-source observation failed: ${persistenceFailure}. The retained records and Agent input remain available; Refresh retries confirmation and saving. ${message}`
          : identityUnconfirmed
          ? `${message} Agent input remains available; Refresh retries confirmation.`
          : `The current native source could not be confirmed. The retained records and Agent input remain available; Refresh retries confirmation. ${message}`,
        evidence: { source: 'agentmux', run: { ...expected.run }, observedAt: Date.now() } })
      try {
        const firstRun = await this.kernel.status(expected.run.runId)
        if (firstRun.runId !== expected.run.runId || firstRun.workspacePath !== expected.workspacePath ||
          firstRun.state.type !== 'running' || !Number.isSafeInteger(firstRun.pid) || !firstRun.pid || firstRun.pid <= 0) {
          throw new AgentMuxError('The original running process could not be confirmed for native discovery.',
            'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
        }
        const checkRun = async (): Promise<AgentMuxStoredAgentSession> => {
          signal.throwIfAborted()
          if (!this.connected || !this.kernel.isConnected() || this.connectionEpoch !== epoch) {
            throw new AgentMuxError('The Runtime observation changed during native discovery.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
          }
          const current = await checkStored()
          const run = await this.kernel.status(expected.run.runId)
          signal.throwIfAborted()
          if (run.runId !== expected.run.runId || run.workspacePath !== expected.workspacePath ||
            run.state.type !== 'running' || run.pid !== firstRun.pid || this.connectionEpoch !== epoch || !this.kernel.isConnected()) {
            throw new AgentMuxError('The original Run process changed during native discovery.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
          }
          return current
        }
        const nativeActor = expected.nativeActor
        const discovery = await provider.discoverNativeSession!({ processId: firstRun.pid, nativeHandle: retained,
          ...(nativeActor && provider.managedAcp?.protocolId === nativeActor.protocolId ? { nativeActor } : {}),
          command: resolveAgentExecutable(executorOptions.commandOverride, provider.executable),
          args: executorOptions.args ?? [], env: executorOptions.env ?? {}, workspacePath: session.workspacePath, signal })
        signal.throwIfAborted()
        const selected = hasSelectedNativeTarget(expected) && !options.requireCurrentSource
        const discovered = resolveNativeSessionWitness(discovery, selected ? expected.nativeHandle : undefined)
        const members = discovery?.candidates ?? (selected && discovery?.handle && discovery.assertPresent ? [discovery] : undefined)
        if (members) {
          await checkRun()
          const candidates = members.map(member => ({ ...member.handle }))
          const observed = await this.registry.update(agentSessionId, expected.run, value => {
            if (!sameNativeHandle(value.nativeHandle, retained)) throw new AgentMuxError('The original target changed during discovery.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
            if (value.nativeSourceObservation?.state === 'ambiguous' && isDeepStrictEqual(value.nativeSourceObservation.candidates, candidates)) return value
            const observedAt = Math.max(Date.now(), value.updatedAt + 1), next = { ...value, updatedAt: observedAt,
              nativeSourceObservation: { state: 'ambiguous' as const, run: { ...value.run }, observedAt,
                reason: 'frontend-selection-unconfirmed', candidates } }
            delete next.observedNativeHandle
            return next
          }, signal)
          this.publishSession(observed)
        }
        if (!discovered || discovered.handle.kind !== 'provider' || discovered.handle.providerId !== session.providerId ||
          normalizeNativeSessionId(discovered.handle.sessionId) !== discovered.handle.sessionId ||
          (discovered.handle.transcriptPath !== undefined &&
            normalizeNativeTranscriptPath(discovered.handle.transcriptPath) !== discovered.handle.transcriptPath)) {
          throw new AgentMuxError('No current main native Session was confirmed. Select a verified Run candidate; the original Run is kept.',
            members ? 'AGENT_NATIVE_IDENTITY_UNCONFIRMED' : 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
        }
        handle = { ...discovered.handle,
          ...(retained?.kind === 'provider' && retained.providerId === discovered.handle.providerId &&
            retained.sessionId === discovered.handle.sessionId && discovered.handle.transcriptPath === undefined &&
            retained.transcriptPath !== undefined ? { transcriptPath: retained.transcriptPath } : {}) }
        const protectsDifferentTarget = (value: AgentMuxStoredAgentSession): boolean =>
          // A reading-only retained locator may acquire its first current-main binding.
          // Any existing conversation authority requires explicit confirmation instead.
          (value.nativeBinding !== undefined || value.reopenedFrom !== undefined || value.pendingInteraction !== undefined ||
            value.terminalPromptReadiness !== undefined || value.promptCompletionAdmission !== undefined ||
            value.terminalPromptSubmission !== undefined || value.nativePromptPredecessor !== undefined || value.hookReceipt !== undefined ||
            value.semanticStatus !== undefined || value.turnUsage !== undefined) &&
          value.nativeHandle !== undefined && (value.nativeHandle.kind !== handle!.kind ||
            value.nativeHandle.sessionId !== handle!.sessionId ||
            (value.nativeHandle.kind === 'provider' && handle!.kind === 'provider' &&
              (value.nativeHandle.providerId !== handle!.providerId ||
                (value.nativeHandle.transcriptPath !== undefined && handle!.transcriptPath !== undefined &&
                  value.nativeHandle.transcriptPath !== handle!.transcriptPath))))
        assertWitness = async () => { await checkRun(); await discovered.assertValid(); await checkRun() }
        await assertWitness()
        if (options.requireCurrentSource) strictWitness = assertWitness
        const current = await checkRun()
        if (!sameNativeHandle(current.nativeHandle, handle) || current.observedNativeHandle !== undefined || current.nativeSourceObservation !== undefined) {
          await this.registry.refresh(agentSessionId, expected.run)
          await assertWitness()
          let indexedOwner: AgentMuxStoredAgentSession | undefined
          try {
            indexedOwner = this.registry.resolve({ kind: 'provider-native', providerId: handle.providerId, sessionId: handle.sessionId })
          } catch (error) {
            if (!(error instanceof AgentMuxError) || error.code !== 'UNKNOWN_AGENT_SESSION_BINDING') throw error
          }
          const durableOwner = (await loadAgentSessionMetadata(this.store)).find(value => value.hostId === expected.hostId &&
            value.nativeHandle?.kind === 'provider' && value.nativeHandle.providerId === handle!.providerId &&
            value.nativeHandle.sessionId === handle!.sessionId)
          if (indexedOwner?.agentSessionId !== durableOwner?.agentSessionId) {
            throw new AgentMuxError('Native source ownership changed during confirmation. Refresh its exact source.',
              'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
          }
          if (durableOwner && durableOwner.agentSessionId !== agentSessionId && protectsDifferentTarget(current)) {
            const observed = await this.registry.update(agentSessionId, expected.run, value => {
              if (!protectsDifferentTarget(value) || !sameNativeHandle(value.nativeHandle, retained)) {
                throw new AgentMuxError('The original resume target changed during confirmation.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
              }
              return { ...value, observedNativeHandle: handle!, updatedAt: Math.max(value.updatedAt, Date.now()) }
            }, signal)
            this.publishSession(observed)
            throw new AgentMuxError(
              'The confirmed current source differs from the explicit semantic resume target. The target and retained records were kept; this refresh did not change the conversation.',
              'AGENT_NATIVE_IDENTITY_UNCONFIRMED')
          }
          if (durableOwner && durableOwner.agentSessionId !== agentSessionId) {
            // This Run proves a readable source, not permission to take another Session's identity.
            sharedOwner = durableOwner
            transient = true
            await assertWitness()
            this.publisher.publish({ type: 'agent-error', agentSessionId,
              code: 'AGENT_NATIVE_IDENTITY_PERSIST_FAILED',
              message: 'The confirmed current conversation is already bound to another Agent Session. Both identities are kept; its records remain readable while this observation is active. Agent input remains available.',
              evidence: { source: 'agentmux', run: { ...expected.run }, observedAt: Date.now() } })
          } else try {
            const next = await this.registry.update(agentSessionId, expected.run, value => {
              if (value.hostId !== expected.hostId || value.providerId !== expected.providerId ||
                value.workspacePath !== expected.workspacePath ||
                (!sameNativeHandle(value.nativeHandle, retained) && !sameNativeHandle(value.nativeHandle, handle))) {
                throw new AgentMuxError('Native discovery cannot replace a concurrent confirmed identity.',
                  'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
              }
              const observedAt = Math.max(Date.now(), value.updatedAt + 1)
              if (protectsDifferentTarget(value)) return { ...value, observedNativeHandle: handle!,
                nativeSourceObservation: { state: 'changed', run: { ...value.run }, observedAt, reason: 'current-main-differs' },
                updatedAt: observedAt }
              const next = { ...value, nativeHandle: handle!,
                nativeBinding: { source: value.nativeBinding?.source ?? (value.reopenedFrom !== undefined
                  ? 'semantic-resume-target' as const : 'process-witness' as const),
                  run: { ...value.run }, observedAt }, updatedAt: Math.max(value.updatedAt, observedAt) }
              delete next.observedNativeHandle
              if (!selected) delete next.nativeSourceObservation
              return next
            }, signal)
            this.publishSession(next)
            if (protectsDifferentTarget(next)) throw new AgentMuxError(
              'The confirmed current source differs from the explicit semantic resume target. The target and retained records were kept; this refresh did not change the conversation.',
              'AGENT_NATIVE_IDENTITY_UNCONFIRMED')
            await this.ensureNativeStatusObservation(next)
          } catch (error) {
            const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
            // A durable commit can report an error after writing; confirm it without reintroducing Runtime.
            const saved = await checkStored()
            if (protectsDifferentTarget(saved)) throw new AgentMuxError(
              'The confirmed current source differs from the explicit semantic resume target. The target and retained records were kept; this refresh did not change the conversation.',
              'AGENT_NATIVE_IDENTITY_UNCONFIRMED')
            if (sameNativeHandle(saved.nativeHandle, handle)) {
              // The same source was durably confirmed by this or another operation.
            } else if (['EIO', 'ENOSPC', 'EDQUOT', 'EACCES', 'EPERM', 'EROFS', 'EMFILE', 'ENFILE',
              'AGENT_SESSION_STORE_LIMIT', 'AGENT_SESSION_STORE_BUSY'].includes(code)) {
              await assertWitness()
              transient = true
              this.publisher.publish({ type: 'agent-error', agentSessionId,
                code: 'AGENT_NATIVE_IDENTITY_PERSIST_FAILED',
                message: 'Saving the current native locator failed. Reading its confirmed records continues while this read or observation is active; Refresh retries saving. Agent input remains available.',
                evidence: { source: 'agentmux', run: { ...expected.run }, observedAt: Date.now() } })
            } else throw error
          }
        }
        if (!transient) assertWitness = undefined
        else await assertWitness()
      } catch (error) {
        signal.throwIfAborted()
        if (options.requireCurrentSource) { diagnose(error instanceof Error ? error.message : 'Current native source confirmation failed.'); throw error }
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
        // Only a failed observation can fall back to an unchanged retained source. Identity conflicts cannot.
        if (!retainedAvailable || code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' || code === 'STALE_AGENT_SESSION' || transient) throw error
        await checkStored()
        handle = retained
        assertWitness = undefined
        let persistenceFailure: string | undefined
        if (code !== 'AGENT_NATIVE_IDENTITY_UNCONFIRMED') {
          try {
            const next = await this.registry.update(agentSessionId, expected.run, value => {
              if (!sameNativeHandle(value.nativeHandle, retained)) throw new AgentMuxError('The original failed source observation is stale.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
              // Failure to observe again cannot resolve an already confirmed conflict.
              if (code !== 'AGENT_NATIVE_IDENTITY_AMBIGUOUS' && value.nativeSourceObservation &&
                  sameRun(value.nativeSourceObservation.run, value.run) && value.nativeSourceObservation.state !== 'unknown') return value
              const observedAt = Math.max(Date.now(), value.updatedAt + 1), result = { ...value, updatedAt: observedAt,
                nativeSourceObservation: { state: code === 'AGENT_NATIVE_IDENTITY_AMBIGUOUS' ? 'ambiguous' as const : 'unknown' as const,
                  run: { ...value.run }, observedAt, reason: 'current-main-unconfirmed' } }
              delete result.observedNativeHandle
              return result
            }, signal)
            this.publishSession(next)
          } catch (saveError) {
            const saveCode = saveError && typeof saveError === 'object' && 'code' in saveError ? String(saveError.code) : ''
            if (saveCode === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' || saveCode === 'STALE_AGENT_SESSION') throw saveError
            await checkStored()
            persistenceFailure = saveError instanceof Error ? saveError.message : 'The observation could not be saved'
          }
        }
        diagnose(error instanceof Error ? error.message : 'Provider source observation failed.', code === 'AGENT_NATIVE_IDENTITY_UNCONFIRMED', persistenceFailure)
      }
      this.hookNativeWitnesses.delete(expected.run.runId)
    }
    if (handle?.kind !== 'provider' || handle.providerId !== session.providerId) {
      throw new AgentMuxError('The exact native Session identity is not available.', 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
    }
    const acceptedHandle = handle
    const matches = (current: AgentSessionHistoryMetadata, hostId: string, run?: AgentMuxRunRef): boolean => {
      if (hostId !== descriptor.hostId || current.providerId !== session.providerId || current.workspacePath !== session.workspacePath) return false
      if (sharedOwner) return transient && original !== undefined && run !== undefined &&
        sameRun(run, original.run) && sameNativeHandle(current.nativeHandle, retained)
      if (sameNativeHandle(options.nativeSource === 'previous' ? current.previousNativeHandle : current.nativeHandle, acceptedHandle)) {
        // A real durable publication ends the temporary fence, including an A→B→A transition.
        transient = false
        assertWitness = undefined
        return true
      }
      return transient && original !== undefined && run !== undefined &&
        sameRun(run, original.run) && sameNativeHandle(current.nativeHandle, retained)
    }
    const assertCurrent = async (): Promise<void> => {
      signal.throwIfAborted()
      if (strictWitness) await strictWitness()
      const current = await this.historyDescriptor(agentSessionId)
      const sameMetadata = current.history && current.hostId === descriptor.hostId &&
        current.history.providerId === session.providerId && current.history.workspacePath === session.workspacePath
      if (sharedOwner) {
        if (!original || current.state !== 'active' || !sameMetadata ||
          !sameNativeHandle(current.history!.nativeHandle, retained)) {
          throw new AgentMuxError('The borrowed native history binding changed. Refresh its exact source.',
            'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
        }
        await assertWitness!()
      } else if (sameMetadata && sameNativeHandle(options.nativeSource === 'previous' ? current.history!.previousNativeHandle : current.history!.nativeHandle, acceptedHandle)) {
        transient = false
        assertWitness = undefined
      } else if (transient && original && current.state === 'active' && sameMetadata &&
        sameNativeHandle(current.history!.nativeHandle, retained)) {
        await assertWitness!()
      } else {
        throw new AgentMuxError('Native history identity changed while reading; reopen its newest page.',
          'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
      }
      signal.throwIfAborted()
      if (strictWitness) await strictWitness()
    }
    await assertCurrent()
    return { sourceHostId: descriptor.hostId, session, provider, executorOptions, handle: acceptedHandle, get transient() { return transient }, matches, assertCurrent }
  }

  /** Read existing Provider conversation history without controlling the Session's Run. */
  async sessionHistoryPage(
    agentSessionId: string,
    options: AgentSessionHistoryPageOptions = {}
  ): Promise<AgentSessionHistoryPage> {
    return this.readSessionHistoryPage(agentSessionId, options)
  }

  private async readSessionHistoryPage(agentSessionId: string, options: AgentSessionHistoryPageOptions,
    originalSource?: AgentSessionHistorySource): Promise<AgentSessionHistoryPage> {
    if (this.providerReadsDisposed) {
      throw new AgentMuxError('History reading client was disposed.', 'AGENT_SESSION_HISTORY_CANCELLED')
    }
    const limit = options.limit ?? 30
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      (options.cursor !== undefined && (typeof options.cursor !== 'string' || !options.cursor || options.cursor.length > 16_384)) ||
      (options.refreshNativeSource !== undefined && typeof options.refreshNativeSource !== 'boolean') ||
      (options.requireCurrentSource !== undefined && options.requireCurrentSource !== true) ||
      (options.requireCurrentSource === true && options.refreshNativeSource !== true) ||
      (options.signal !== undefined && !(options.signal instanceof AbortSignal)) ||
      (options.nativeSource !== undefined && options.nativeSource !== 'previous') ||
      (options.nativeSource !== undefined && options.refreshNativeSource === true) ||
      (options.refreshNativeSource === true && options.cursor !== undefined)) {
      throw new AgentMuxError('History page requires a finite limit from 1 to 100 and an opaque cursor.', 'INVALID_AGENT_SESSION_HISTORY_OPTIONS')
    }
    if (this.providerReads.size >= PROVIDER_READ_MAX_CONCURRENT) {
      throw new AgentMuxError('History reading is busy; retry after the current page finishes.', 'AGENT_SESSION_HISTORY_BUSY')
    }
    options.signal?.throwIfAborted()
    const lifetime = this.providerReadLifetime('history', agentSessionId)
    const { controller, read } = lifetime
    const cancelled = () => controller.abort(options.signal?.reason)
    options.signal?.addEventListener('abort', cancelled, { once: true })
    try {
      const binding = await read(this.nativeHistoryBinding(agentSessionId, options, controller.signal, 'read', originalSource))
      const { session, provider, handle } = binding
      options = { ...options, ...binding.executorOptions }
      if (!provider.readSessionHistoryPage) {
        throw new AgentMuxError('This Provider does not expose native conversation history.', 'AGENT_SESSION_HISTORY_UNSUPPORTED')
      }
      const source = { providerId: session.providerId, nativeSessionId: handle.sessionId }
      const contentSigningSecret = (await read(this.store.readMetadata(agentSessionId)))?.hookToken
      const page = await read(provider.readSessionHistoryPage({
        agentSessionId, ...(contentSigningSecret === undefined ? {} : { contentSigningSecret }), source, limit, signal: controller.signal,
        command: resolveAgentExecutable(options.commandOverride, provider.executable),
        args: options.args ?? [], env: options.env ?? {}, workspacePath: session.workspacePath,
        ...(handle.transcriptPath === undefined ? {} : { transcriptPath: handle.transcriptPath }),
        ...(options.cursor === undefined ? {} : { cursor: options.cursor })
      }))
      controller.signal.throwIfAborted()
      await read(binding.assertCurrent())
      const normalized = normalizeSessionHistoryPage(source, page, limit)
      const nativeInputCoverage = page.items.length === normalized.items.length && page.items.every((item, index) =>
        isDeepStrictEqual(item.conversation?.nativeInput, normalized.items[index]?.conversation?.nativeInput))
      const items = await read(confirmNativeInputAdoptions(normalized.items, { hostId: binding.sourceHostId, agentSessionId }, source, key => this.inspectAgentPromptSubmission(key), controller.signal))
      await this.observeNotificationAdoptions(items)
      // A single page/record is only an adoption candidate. Only this original
      // whole cut may settle a queued input; no extra history scan is started.
      if (nativeInputCoverage && options.cursor === undefined && normalized.nextCursor === null && normalized.changesCursor)
        await this.observeQueuedPromptResults(agentSessionId, source, items, controller.signal, () => binding.assertCurrent())
      return { agentSessionId, sourceHostId: binding.sourceHostId, ...normalizeSessionHistoryPage(source, { ...normalized, items }, limit) }
    } finally {
      options.signal?.removeEventListener('abort', cancelled)
      lifetime.close()
    }
  }

  /** A durable original Provider cut: current tail by default, or an explicit cut-only beginning. */
  async sessionHistoryCheckpoint(agentSessionId: string, options: Pick<AgentSessionHistoryPageOptions, 'signal' | 'commandOverride' | 'args' | 'env' | 'nativeSource'> & { position?: 'beginning' } = {}): Promise<NativeConversationCheckpoint> {
    if (options.position !== undefined && options.position !== 'beginning') throw new AgentMuxError('Native checkpoint position must be beginning when supplied.', 'INVALID_CONTROL_REQUEST')
    const page = await this.nativeHistoryChangesPage(agentSessionId, { ...options, ...(options.position === 'beginning' ? { head: true as const } : { tail: true as const }) })
    return page.checkpoint
  }

  /** Resume after a persisted source cut; notifications only wake this authoritative read. */
  async readSessionHistoryChanges(agentSessionId: string, options: Pick<AgentSessionHistoryPageOptions, 'signal' | 'commandOverride' | 'args' | 'env' | 'limit' | 'nativeSource'> & { checkpoint: NativeConversationCheckpoint }): Promise<NativeConversationChangesPage> {
    const checkpoint = parseNativeConversationCheckpoint(options.checkpoint)
    if (checkpoint.agentSessionId !== agentSessionId) throw new AgentMuxError('The checkpoint belongs to another original Session.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
    return this.nativeHistoryChangesPage(agentSessionId, { ...options, checkpoint })
  }

  private async nativeHistoryChangesPage(agentSessionId: string, options: Pick<AgentSessionHistoryPageOptions, 'signal' | 'commandOverride' | 'args' | 'env' | 'limit' | 'nativeSource'> & { checkpoint?: NativeConversationCheckpoint; through?: NativeConversationCheckpoint; recover?: NativeConversationCheckpoint; tail?: true; head?: true; snapshot?: 'scope' | 'range' },
    originalSource?: AgentSessionHistorySource): Promise<NativeConversationChangesPage> {
    if (this.providerReadsDisposed) throw new AgentMuxError('Conversation reader was disposed.', 'AGENT_SESSION_HISTORY_CANCELLED')
    const limit = options.limit ?? 30
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new AgentMuxError('Changes require a finite limit from 1 to 100.', 'INVALID_AGENT_SESSION_HISTORY_OPTIONS')
    if (this.providerReads.size >= PROVIDER_READ_MAX_CONCURRENT) throw new AgentMuxError('Conversation reading is busy; retry this original checkpoint.', 'AGENT_SESSION_HISTORY_BUSY')
    options.signal?.throwIfAborted()
    const lifetime = this.providerReadLifetime('history', agentSessionId), { controller, read } = lifetime
    const cancel = () => controller.abort(options.signal?.reason)
    options.signal?.addEventListener('abort', cancel, { once: true })
    try {
      const binding = await read(this.nativeHistoryBinding(agentSessionId, options, controller.signal, 'read', originalSource))
      const { provider, session, handle } = binding, source = { providerId: session.providerId, nativeSessionId: handle.sessionId }
      if (!provider.readConversationChanges) throw new AgentMuxError('This Provider cannot resume durable changes. Existing history and Agent input remain available.', 'AGENT_CONVERSATION_CHANGES_UNSUPPORTED')
      if (options.checkpoint && (options.checkpoint.source.providerId !== source.providerId || options.checkpoint.source.nativeSessionId !== source.nativeSessionId))
        throw new AgentMuxError('The original native conversation source changed. Keep its checkpoint and inspect the new sharing boundary.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
      const executor = binding.executorOptions, contentSigningSecret = (await read(this.store.readMetadata(agentSessionId)))?.hookToken
      const nativeSnapshotSecret = options.snapshot || options.recover || options.checkpoint?.cursor.startsWith('nsc1.') || options.through?.cursor.startsWith('nsc1.') ? await read(this.nativeSnapshotSecret(!!options.snapshot)) : undefined
      const page = await read(provider.readConversationChanges({ agentSessionId, source, limit, signal: controller.signal,
        nativeSnapshotDirectory: join(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory, 'native-source-snapshots'), ...(nativeSnapshotSecret ? { nativeSnapshotSecret } : {}), ...(options.snapshot ? { snapshot: options.snapshot } : {}),
        command: resolveAgentExecutable(executor.commandOverride, provider.executable), args: executor.args ?? [], env: executor.env ?? {}, workspacePath: session.workspacePath,
        ...(contentSigningSecret === undefined ? {} : { contentSigningSecret }), ...(handle.transcriptPath === undefined ? {} : { transcriptPath: handle.transcriptPath }),
        ...(options.through ? {through:options.through.cursor} : {}), ...(options.recover ? {recover:options.recover.cursor} : {}), ...(options.checkpoint ? { after: options.checkpoint.cursor } : {}), ...(options.tail ? { tail: true as const } : {}), ...(options.head ? { head: true as const } : {}) }))
      if (options.snapshot && !page.cursor.startsWith('nsc1.')) throw new AgentMuxError('This Provider does not expose immutable source custody. Ordinary reads remain available.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
      await read(binding.assertCurrent())
      const nativeSnapshot = decodeNativeSnapshotCursor({ agentSessionId, source, ...(nativeSnapshotSecret ? { nativeSnapshotSecret } : {}), contentSigningSecret: contentSigningSecret ?? '', transcriptPath: handle.transcriptPath ?? '', command: '', args: [], env: {}, workspacePath: session.workspacePath, limit, signal: controller.signal }, page.cursor)
      const checkpoint = { agentSessionId, source, cursor: page.cursor, ...(nativeSnapshot?.kind === 'scope' ? { scopeEvidence: { reference: nativeSnapshot.reference } } : {}) }, ref = { hostId: 'local', agentSessionId }
      const normalized = parseNativeConversationChangesPage({ ...ref, source: page.source, items: page.items, ...(page.digests ? { digests: page.digests } : {}), ...(page.identities ? { identities: page.identities } : {}), ...(page.recoveryRange ? { recoveryRange: { from: { agentSessionId, source, cursor: page.recoveryRange.from }, through: { agentSessionId, source, cursor: page.recoveryRange.through } } } : {}), checkpoint, more: page.more }, { ...ref, checkpoint: options.checkpoint ?? checkpoint, limit })
      const items = await read(confirmNativeInputAdoptions(normalized.items, { hostId: binding.sourceHostId, agentSessionId }, source, key => this.inspectAgentPromptSubmission(key), controller.signal))
      await this.observeNotificationAdoptions(items)
      return { ...normalized, items: normalizeSessionHistoryPage(source, { source, items, nextCursor: null }, limit).items }
    } finally { options.signal?.removeEventListener('abort', cancel); lifetime.close() }
  }

  /** Persist only qualified original queue results already read in one complete native cut. */
  private async observeQueuedPromptResults(agentSessionId: string, source: AgentSessionHistorySource,
    items: readonly AgentSessionHistoryItem[], signal: AbortSignal, assertCurrent: () => Promise<void>): Promise<void> {
    const keys = new Map<string, AgentPromptInputKey>()
    for (const item of items) {
      const key = item.conversation?.adoptedInput?.key
      if (key?.agentSessionId === agentSessionId) keys.set(JSON.stringify(key), key)
    }
    for (const key of keys.values()) {
      const run = key.expectedRun
      try {
        signal.throwIfAborted()
        const record = await this.inspectAgentPromptSubmission(key)
        if (!record || finalPromptNativeResult(record.nativeResult)) continue
        const result = queuedPromptNativeResult(record, source, items)
        if (!result) continue
        await assertCurrent()
        const session = await this.store.readMetadata(agentSessionId)
        if (!session || !sameRun(session.run, run) || session.providerId !== source.providerId || session.nativeHandle?.kind !== 'provider' ||
            session.nativeHandle.sessionId !== source.nativeSessionId || !record.nativeSource || !sameNativeHandle(record.nativeSource.nativeHandle, session.nativeHandle)) continue
        await this.store.settlePromptAdmission(record, { ...record, nativeResult: result }, signal)
      } catch (error) {
        signal.throwIfAborted()
        this.publisher.publish({ type: 'agent-error', agentSessionId, code: 'AGENT_NATIVE_RESULT_UNCONFIRMED',
          message: 'The original queued input result could not be retained. Its original key and input remain available: ' + String(error),
          evidence: { source: 'agentmux', run: { ...run }, observedAt: Date.now() } })
      }
    }
  }

  /** Read exact recorded content in its original native source; caller fields never authorize a path. */
  async sessionHistoryResource(agentSessionId: string, input: AgentSessionHistoryResourceReadOptions): Promise<AgentSessionHistoryResourceReadResult> {
    const checked = parseSessionHistoryResourceOptions(input)
    input = { ...checked, source: { ...checked.source },
      ...(checked.args ? { args: [...checked.args] } : {}), ...(checked.env ? { env: { ...checked.env } } : {}) }
    if (this.providerReadsDisposed) throw new AgentMuxError('History reading client was disposed.', 'AGENT_SESSION_HISTORY_CANCELLED')
    if (this.providerReads.size >= PROVIDER_READ_MAX_CONCURRENT) throw new AgentMuxError('History reading is busy; retry this resource.', 'AGENT_SESSION_HISTORY_BUSY')
    input.signal?.throwIfAborted()
    const lifetime = this.providerReadLifetime('history', agentSessionId), { controller, read } = lifetime
    const cancel = (): void => controller.abort(input.signal?.reason)
    input.signal?.addEventListener('abort', cancel, { once: true })
    try {
      const retained = await read(this.historyDescriptor(agentSessionId))
      const previous = retained.history?.previousNativeHandle
      const matchesPrevious = previous?.providerId === input.source.providerId && previous.sessionId === input.source.nativeSessionId &&
        retained.history?.nativeHandle?.sessionId !== input.source.nativeSessionId
      const binding = await read(this.nativeHistoryBinding(agentSessionId, { ...input, ...(matchesPrevious ? { nativeSource: 'previous' as const } : {}) }, controller.signal, 'read'))
      const { session, provider, handle } = binding
      input = { ...input, ...binding.executorOptions }
      const source = { providerId: session.providerId, nativeSessionId: handle.sessionId }
      if (source.providerId !== input.source.providerId || source.nativeSessionId !== input.source.nativeSessionId)
        throw new AgentMuxError('The resource belongs to another native source.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
      const identity = { agentSessionId, source, ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
        recordId: input.recordId, partIndex: input.partIndex }
      if (isNativeContentReference(input.expectedReference)) {
        const contentSigningSecret = (await read(this.store.readMetadata(agentSessionId)))?.hookToken
        const nativeSnapshotSecret = nativeContentSnapshotBacked(input.expectedReference) ? await read(this.nativeSnapshotSecret(false)) : undefined
        const context = { agentSessionId, ...(nativeSnapshotSecret ? { nativeSnapshotSecret } : {}), nativeSnapshotDirectory: join(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory, 'native-source-snapshots'), ...(contentSigningSecret === undefined ? {} : { contentSigningSecret }), source, signal: controller.signal,
          command: resolveAgentExecutable(input.commandOverride, provider.executable), args: input.args ?? [], env: input.env ?? {},
          workspacePath: session.workspacePath, ...(handle.transcriptPath === undefined ? {} : { transcriptPath: handle.transcriptPath }) }
        const backing = nativeContentSnapshotBacking(input.expectedReference, nativeSnapshotSecret)
        if (backing) Object.assign(context, { nativeSnapshotReference: backing })
        let authorizedReference = input.expectedReference
        let originalKind: AgentSessionHistoryItem['kind'] | undefined
        if (input.markdownImage || nativeContentNeedsRevalidation(input.expectedReference, contentSigningSecret, nativeSnapshotSecret)) {
          // The Provider reissues a retired credential's exact extent. Markdown file IO also
          // needs its original speaker and purpose even when the signed text remains valid.
          let cursor: string | undefined
          for (;;) {
            const page = provider.readSessionHistoryRecord
              ? { items: [await read(provider.readSessionHistoryRecord({ ...context, recordId: input.recordId, ...(input.turnId === undefined ? {} : { turnId: input.turnId }) }))], nextCursor: null }
              : await read(provider.readSessionHistoryPage!({ ...context, limit: 100, ...(cursor === undefined ? {} : { cursor }) }))
            const item = page.items.find(value => value.id === input.recordId && value.turnId === input.turnId)
            if (item) {
              const part = item.contentParts[input.partIndex]
              if (part?.kind !== 'resource' || part.resourceType !== 'text') throw new AgentMuxError('The original native content is no longer the same resource.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
              revalidateNativeContentReference(input.expectedReference, part.reference, contentSigningSecret, nativeSnapshotSecret)
              authorizedReference = part.reference; originalKind = item.kind; break
            }
            if (!page.nextCursor) throw new AgentMuxError('The original native record is no longer present.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
            if (page.nextCursor === cursor) throw new AgentMuxError('The native Provider did not advance the exact-record search.', 'INVALID_AGENT_SESSION_HISTORY_PAGE')
            cursor = page.nextCursor
          }
        }
        const result = await read(readNativeContentResource(context, { ...input, expectedReference: authorizedReference }, originalKind))
        await read(binding.assertCurrent())
        return { ...identity, reference: input.expectedReference, result: result.status === 'fragment' && authorizedReference !== input.expectedReference
          ? { ...result, continuationReference: authorizedReference } : result }
      }
      if (input.offsetBytes !== undefined) throw new AgentMuxError('Binary resources do not accept a text-content offset.', 'INVALID_AGENT_SESSION_HISTORY_RESOURCE')
      if (!provider.readSessionHistoryRecord) return { ...identity, reference: input.expectedReference,
        result: { status: 'unavailable', code: 'AGENT_SESSION_HISTORY_RECORD_UNSUPPORTED',
          message: 'This Provider cannot locate an exact native record. The original resource reference remains available.' } }
      const located = await read(provider.readSessionHistoryRecord({ source, recordId: input.recordId,
        ...(input.turnId === undefined ? {} : { turnId: input.turnId }), signal: controller.signal,
        command: resolveAgentExecutable(input.commandOverride, provider.executable), args: input.args ?? [], env: input.env ?? {},
        workspacePath: session.workspacePath, ...(handle.transcriptPath === undefined ? {} : { transcriptPath: handle.transcriptPath }) }))
      const record = normalizeSessionHistoryPage(source, { source, items: [located], nextCursor: null }, 1).items[0]!
      if (record.id !== input.recordId || input.turnId !== undefined && record.turnId !== input.turnId)
        throw new AgentMuxError('The native lookup returned another record.', 'UNKNOWN_AGENT_SESSION_HISTORY_RECORD')
      const part = record.contentParts[input.partIndex]
      if (input.markdownImage) {
        await read(binding.assertCurrent())
        const result = await read(readRecordedMarkdownImage(part, input, input.maxBytes ?? SESSION_HISTORY_IMAGE_MAX_BYTES, controller.signal, record.kind))
        await read(binding.assertCurrent())
        return { ...identity, reference: input.expectedReference, result }
      }
      if (!part || part.kind !== 'resource' || part.resourceType !== (input.representation === 'file' ? 'file' : 'image') || part.reference !== input.expectedReference)
        throw new AgentMuxError('The exact resource part changed or has another type.', 'AGENT_SESSION_HISTORY_RESOURCE_MISMATCH')
      await read(binding.assertCurrent())
      const result = await read(input.representation === 'file'
        ? readRecordedFile(part.reference, input.maxBytes ?? SESSION_HISTORY_IMAGE_MAX_BYTES, controller.signal, part.label)
        : readRecordedImage(part.reference, input.maxBytes ?? SESSION_HISTORY_IMAGE_MAX_BYTES, controller.signal))
      await read(binding.assertCurrent())
      return { ...identity, reference: part.reference, ...(part.label === undefined ? {} : { label: part.label }), result }
    } finally { input.signal?.removeEventListener('abort', cancel); lifetime.close() }
  }

  /** Observe an exact durable native source only while a Consumer needs it. No Runtime connection. */
  async observeSessionHistory(
    agentSessionId: string,
    listener: (observation: AgentSessionHistoryObservation) => void,
    options: AgentSessionHistoryObservationOptions = {}
  ): Promise<AgentSessionHistoryObservationHandle> {
    if (this.providerReadsDisposed) throw new AgentMuxError('History observer client was disposed.', 'AGENT_SESSION_HISTORY_CANCELLED')
    options.signal?.throwIfAborted()
    const invocation = {
      ...(options.nativeSource ? { nativeSource: options.nativeSource } : {}),
      ...(options.commandOverride === undefined ? {} : { commandOverride: options.commandOverride }),
      ...(options.args === undefined ? {} : { args: [...options.args] }),
      ...(options.env === undefined ? {} : { env: { ...options.env } })
    }
    // Missing overrides and explicit empty overrides have different Executor-owner semantics.
    const key = JSON.stringify([agentSessionId, invocation.nativeSource ?? null, invocation.commandOverride ?? null, invocation.args ?? null,
      invocation.env === undefined ? null : Object.entries(invocation.env).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)])
    return await this.historyObservationPool.observe(key, listener, options.signal, (signal, notify, released) =>
      this.acquireSessionHistoryObservation(agentSessionId, notify, { ...invocation, signal }, released))
  }

  private async acquireSessionHistoryObservation(
    agentSessionId: string,
    listener: (observation: AgentSessionHistoryObservation) => void,
    options: AgentSessionHistoryObservationOptions,
    onRelease: (reason: unknown) => void
  ): Promise<AgentSessionHistoryObservationHandle> {
    options.signal?.throwIfAborted()
    const controller = new AbortController()
    const resources = this.historyObservationControllers.get(agentSessionId) ?? new Set<NativeHistoryObservationResource>()
    this.historyObservationControllers.set(agentSessionId, resources)
    const resource: NativeHistoryObservationResource = { controller, binding: null }
    resources.add(resource)
    let observer: AgentSessionHistoryObservationHandle | undefined
    const sourceClosed = (): void => controller.abort(observer?.closed?.reason ?? new AgentMuxError(
      'The native history observation resource was released.', 'AGENT_SESSION_HISTORY_CANCELLED'))
    let unsubscribe = (): void => {}
    const cancel = (): void => controller.abort(options.signal?.reason ??
      new AgentMuxError('History observation was cancelled.', 'AGENT_SESSION_HISTORY_CANCELLED'))
    options.signal?.addEventListener('abort', cancel, { once: true })
    let rejectCancelled!: (reason: unknown) => void
    const cancelled = new Promise<never>((_resolve, reject) => { rejectCancelled = reject })
    const timer = setTimeout(() => controller.abort(new AgentMuxError(
      'Native source observation could not be established. Refresh remains available.',
      'AGENT_SESSION_HISTORY_OBSERVATION_TIMEOUT'
    )), SESSION_HISTORY_TIMEOUT_MS)
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      clearTimeout(timer)
      observer?.closed?.removeEventListener('abort', sourceClosed)
      observer?.dispose()
      unsubscribe()
      options.signal?.removeEventListener('abort', cancel)
      resource.binding = null
      resources.delete(resource)
      if (!resources.size) this.historyObservationControllers.delete(agentSessionId)
      onRelease(controller.signal.reason)
    }
    controller.signal.addEventListener('abort', () => {
      release()
      rejectCancelled(controller.signal.reason)
    }, { once: true })
    const notify = (observation: AgentSessionHistoryObservation): void => {
      if (controller.signal.aborted) return
      try { listener(observation) } catch {
        // As for onEvent, Consumer callbacks cannot become part of healthy
        // Run transport or lifecycle control. Their reporting belongs to them.
      }
    }
    try {
      const binding = await Promise.race([this.nativeHistoryBinding(agentSessionId, options, controller.signal, 'observe'), cancelled])
      const { session, provider, handle, matches } = binding
      options = { ...options, ...binding.executorOptions }
      if (!provider.observeSessionHistory) {
        throw new AgentMuxError('This Provider does not support automatic native history observation. Explicit Refresh remains available.', 'AGENT_SESSION_HISTORY_OBSERVATION_UNSUPPORTED')
      }
      const source = { providerId: session.providerId, nativeSessionId: handle.sessionId }
      unsubscribe = this.publisher.onStatusEvent((event) => {
        // Only a true locator binding change can invalidate this watch. Ordinary
        // updatedAt/status/PTY events must never cause a rebind or a page read.
        if (event.type !== 'agent-session' || event.session.agentSessionId !== agentSessionId ||
          matches(event.session, event.session.hostId, event.session.run)) return
        notify({ kind: 'unavailable', agentSessionId, source, code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED',
          message: 'The native history binding changed. The previous window is retained; explicitly refresh its source.' })
        controller.abort(new AgentMuxError('Native history binding changed.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
      })
      let pendingChange: AgentSessionHistoryObservation | null = null
      let checkingChange = false
      const flushChange = (): void => {
        if (checkingChange || !pendingChange || resource.binding !== binding || controller.signal.aborted) return
        checkingChange = true
        void (async () => {
          try {
            while (pendingChange && !controller.signal.aborted && resource.binding === binding) {
              const observation = pendingChange
              pendingChange = null
              await binding.assertCurrent()
              if (!controller.signal.aborted && resource.binding === binding) notify({ ...observation, agentSessionId })
            }
          } catch (error) {
            if (!controller.signal.aborted && resource.binding === binding) {
              const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                ? error.code : 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE'
              notify({ kind: 'unavailable', agentSessionId, source, code,
                message: error instanceof Error ? error.message : 'The current native source could not be confirmed. Existing records and input are kept.' })
              // A failed source check does not retire the exact native watch. Only an
              // actual identity change or cancellation ends it; a new event can revalidate.
              if (code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' || code === 'AGENT_SESSION_HISTORY_CANCELLED') controller.abort(error)
            }
          } finally { checkingChange = false; flushChange() }
        })()
      }
      const acquiring = provider.observeSessionHistory({
        source, signal: controller.signal,
        command: resolveAgentExecutable(options.commandOverride, provider.executable),
        args: options.args ?? [], env: options.env ?? {}, workspacePath: session.workspacePath,
        ...(handle.transcriptPath === undefined ? {} : { transcriptPath: handle.transcriptPath }),
        onChange: (observation) => {
          if (observation.source && (observation.source.providerId !== source.providerId ||
            observation.source.nativeSessionId !== source.nativeSessionId)) {
            notify({ kind: 'unavailable', agentSessionId, source, code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED',
              message: 'Provider observed a different native history source. The existing window is retained.' })
            controller.abort(new AgentMuxError('Provider observed another native source.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
            return
          }
          if (observation.kind === 'invalidated' && binding.transient) {
            pendingChange = { ...observation, agentSessionId } // One invalidation covers every version seen while confirmation is pending.
            flushChange()
            return
          }
          notify({ ...observation, agentSessionId })
          // A bounded read failure is observation uncertainty, not a lost
          // source. Providers may recover on the next exact native event.
          if (observation.kind === 'unavailable' && observation.code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED') {
            controller.abort(new AgentMuxError(observation.message, observation.code))
          }
        }
      }).then((handle) => {
        observer = handle
        if (controller.signal.aborted) handle.dispose()
        else if (handle.closed) {
          handle.closed.addEventListener('abort', sourceClosed, { once: true })
          if (handle.closed.aborted) sourceClosed()
        }
        return handle
      })
      const acquired = await Promise.race([acquiring, cancelled])
      controller.signal.throwIfAborted()
      if (acquired.source.providerId !== source.providerId || acquired.source.nativeSessionId !== source.nativeSessionId) {
        throw new AgentMuxError('Provider observed a different native history source.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
      }
      await Promise.race([binding.assertCurrent(), cancelled])
      resource.binding = binding
      flushChange()
      clearTimeout(timer)
      return { source, dispose: () => controller.abort(new AgentMuxError(
        'The history observation Consumer released its handle.', 'AGENT_SESSION_HISTORY_CANCELLED'
      )) }
    } catch (error) {
      if (!controller.signal.aborted) controller.abort(error)
      release()
      throw error
    }
  }

  private providerReadLifetime(purpose: 'history' | 'hooks', agentSessionId?: string) {
    const prefix = purpose === 'history' ? 'AGENT_SESSION_HISTORY' : 'AGENT_HOOK_READ'
    if (this.providerReadsDisposed) throw new AgentMuxError('Provider reading client was disposed.', `${prefix}_CANCELLED`)
    if (this.providerReads.size >= PROVIDER_READ_MAX_CONCURRENT) {
      throw new AgentMuxError('Provider reading is busy; retry after a current read finishes.', `${prefix}_BUSY`)
    }
    const controller = new AbortController()
    this.providerReads.add(controller)
    if (agentSessionId !== undefined) this.providerReadSubjects.set(controller, agentSessionId)
    // Times out only after a stall: every completed physical read of this page restarts the wait.
    const stalled = () => controller.abort(new AgentMuxError(
      'Native Provider reading made no progress and timed out.', `${prefix}_TIMEOUT`))
    let timer = setTimeout(stalled, SESSION_HISTORY_TIMEOUT_MS)
    const unwatch = watchSessionHistoryProgress(controller.signal, () => {
      if (controller.signal.aborted) return
      clearTimeout(timer); timer = setTimeout(stalled, SESSION_HISTORY_TIMEOUT_MS)
    })
    let abort!: () => void
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(controller.signal.reason)
      controller.signal.addEventListener('abort', abort, { once: true })
    })
    let currentRead: Promise<unknown> | undefined
    return {
      controller,
      read: <T>(operation: Promise<T>): Promise<T> => {
        currentRead = operation
        return Promise.race([operation, cancelled])
      },
      close: (): void => {
        clearTimeout(timer); unwatch()
        controller.signal.removeEventListener('abort', abort)
        const release = (): void => { this.providerReads.delete(controller) }
        if (currentRead) void currentRead.then(release, release)
        else release()
      }
    }
  }

  private cancelProviderReads(): void {
    for (const controller of this.providerReads) {
      controller.abort(new AgentMuxError('History reading was cancelled when the client disconnected.', 'AGENT_SESSION_HISTORY_CANCELLED'))
    }
  }

  resolveAgentSession(lookup: AgentMuxAgentSessionLookup): AgentMuxAgentSession {
    return this.projectSession(this.registry.resolve(lookup))
  }

  runtimeIdentity(): AgentMuxRuntimeIdentity {
    const identity = this.kernel.identity()
    return {
      hostId: 'local',
      ...(this.kernel.runtimeOwnership ? { ownership: this.kernel.runtimeOwnership } : {}),
      buildIdentity: identity.buildIdentity,
      protocolVersion: identity.protocolVersion,
      processId: null,
      instanceId: identity.daemonInstanceId
    }
  }

  private readonly inputPerformance = createInputPerformanceRecorder()

  /** Local costs only; does not connect, probe or change any Run. */
  async clientPerformanceDiagnostics(options?: { signal?: AbortSignal }): Promise<ClientPerformanceDiagnostics> {
    options?.signal?.throwIfAborted()
    return { processId: process.pid, observedAt: Date.now(), input: this.inputPerformance.snapshot(), carrier: hostedCarrierPerformance.snapshot() }
  }

  async runtimeDiagnostics(options?: { signal?: AbortSignal }): Promise<AgentMuxRuntimeDiagnostics> {
    options?.signal?.throwIfAborted()
    this.requireConnected()
    const identity = this.kernel.identity()
    return {
      nodeVersion: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      supported: supportedCtxmuxArtifactPlatform() !== null,
      ctxmux: {
        state: {
          configuredDirectory: this.kernel.stateDirectory,
          servingDirectory: this.kernel.runtimeOwnership === 'owned' ? this.kernel.stateDirectory : null
        },
        serving: {
          buildIdentity: identity.buildIdentity,
          protocolVersion: identity.protocolVersion,
          instanceId: identity.daemonInstanceId,
          sourceCommit: null
        },
        bundled: {
          version: CTXMUX_VERSION,
          sourceCommit: CTXMUX_COMMIT,
          artifactPlatform: supportedCtxmuxArtifactPlatform() ?? `${process.platform}-${process.arch}`
        },
        ready: true,
        capabilities: {
          transport: 'local-unix',
          orderedOutputBytes: true,
          boundedReplay: true,
          recoverableInput: true,
          resize: true,
          interrupt: true,
          completeStop: true
        }
      }
    }
  }

  /** Retained Run/output/attachment facts from ctxmux's public paged inventory, without lifecycle changes. */
  async runtimeResourceSnapshot(options?: { signal?: AbortSignal }): Promise<AgentMuxRuntimeResourceSnapshot> {
    options?.signal?.throwIfAborted()
    this.requireConnected()
    return await this.kernel.resourceSnapshot(options)
  }

  /** Original committed records only. This observation does not require or prepare Native. */
  async agentSessionResourceSnapshot(options?: { signal?: AbortSignal }): Promise<import('./types.js').AgentMuxAgentSessionResourceSnapshot> {
    options?.signal?.throwIfAborted()
    if (!this.store.agentSessionResourceCounts) throw new AgentMuxError('This original Store does not provide Agent counts.', 'AGENT_RESOURCE_UNAVAILABLE')
    const counts = await this.store.agentSessionResourceCounts('local', options?.signal)
    if (![counts.saved, counts.retired].every(n => Number.isSafeInteger(n) && n >= 0)) throw new AgentMuxError('Invalid original Agent counts.', 'AGENT_RESOURCE_UNAVAILABLE')
    options?.signal?.throwIfAborted()
    return { ...counts, observedAt: Date.now() }
  }

  /** One independent thin inventory; this reader never holds the Native-only or records source. */
  async runningSavedAgentResourceSnapshot(options?: { signal?: AbortSignal }): Promise<import('./types.js').AgentMuxRunningSavedAgentResourceSnapshot> {
    options?.signal?.throwIfAborted()
    this.requireConnected()
    if (!this.store.runningSavedAgentCount) throw new AgentMuxError('This original Store does not provide Agent counts.', 'AGENT_RESOURCE_UNAVAILABLE')
    const original = this.kernel.identity().daemonInstanceId
    const { resources, runningRunIds } = await this.kernel.resourceInventory(options)
    const count = await this.store.runningSavedAgentCount('local', runningRunIds, options?.signal)
    options?.signal?.throwIfAborted()
    if (this.kernel.identity().daemonInstanceId !== original) throw new AgentMuxError('The original Native source changed during this count.', 'CTXMUX_DISCONNECTED')
    if (!Number.isSafeInteger(count) || count < 0 || count > resources.runningRuns) throw new AgentMuxError('Invalid original Agent count.', 'AGENT_RESOURCE_UNAVAILABLE')
    return { count, observedAt: Date.now(), nativeObservedAt: resources.observedAt, nativeInstanceId: original }
  }

  /** Read bounded storage facts for the original Run through its public Native owner. */
  async observeRunStorage(run: AgentMuxRunRef): Promise<AgentMuxRunStorageObservation> {
    this.requireConnected()
    const runtime = this.runtimeIdentity(), originalRun = { ...run }
    const observation = await this.kernel.observeStorage(originalRun.runId)
    return { ...observation, run: originalRun, runtime, observedAt: Date.now() }
  }

  async probeAgent(providerId: AgentProviderId, commandOverride?: string, context: AgentExecutableProbeContext = {}): Promise<AgentCapabilitySnapshot> {
    await this.prepareExecutionEnvironment({ refresh: true })
    return this.probePreparedAgent(providerId, commandOverride, context)
  }

  /** The current create/recovery operation already prepared its Host environment. */
  private async probePreparedAgent(providerId: AgentProviderId, commandOverride?: string, context: AgentExecutableProbeContext = {}): Promise<AgentCapabilitySnapshot> {
    const observations: AgentMuxExecutorProbeResult[] = []
    const observe = async (executable: string) => {
      const observation = await classifyExecutable(executable, context)
      observations.push(structuredClone(observation))
      return observation
    }
    const capability = await this.providers.get(providerId).probeCapabilities(
      { hasExecutable: async executable => (await observe(executable)).availability === 'available', observeExecutable: observe },
      commandOverride
    )
    const observation = capability.executableObservation
    if (!observation) return capability
    const original = [...observations].reverse().find(value => value.executable === observation.executable)
    // Pair machine facts only. Provider wording cannot grant or revoke execution;
    // expose the Host's original cause instead of the Provider's presentation.
    const { executableObservation: _contributed, ...originalCapability } = capability
    return { ...originalCapability, ...(original?.availability === observation.availability ? { executableObservation: original } : {}) }
  }

  /**
   * 三态探测：这个 Executor 在本 Host 上是 available / missing / check-failed（环境退化）。
   *
   * 复用 Provider 自己的命令解析（commandOverride 优先，否则 catalog executable——那段逻辑住在
   * agent-provider 的 probeCapabilities 里，是唯一出处），只把它解析出的那条命令交给 classifyExecutable
   * 三态归类：`probeAgent` 里的 boolean `installed` 会把「查不成」折进「没装」，而发现列表必须区分二者
   * （那正是那次误报要防的）。启动仅把准确缺失作为文件前置拒绝；检查失败由原 Native 执行裁定。
   */
  async probeExecutorAvailability(providerId: AgentProviderId, commandOverride?: string, context: AgentExecutableProbeContext = {}): Promise<AgentMuxExecutorProbeResult> {
    await this.prepareExecutionEnvironment({ refresh: true })
    // 借 probeCapabilities 的命令解析：它把解析后的命令传给 hasExecutable，我们截下那条命令再三态归类，
    // 不在这里重抄一份 commandOverride/catalog 的取舍（重抄一份就是第二处会漂移的命令解析）。
    let resolvedCommand: string | null = null
    await this.providers.get(providerId).probeCapabilities(
      { async hasExecutable(command) { resolvedCommand = command; return false } },
      commandOverride
    )
    if (resolvedCommand === null) throw new AgentMuxError('Executor availability probe did not resolve a command.', 'AGENT_NOT_FOUND')
    return await classifyExecutable(resolvedCommand, context)
  }

  private async withRunSnapshot<T, R>(target: string | null, read: (wasRemoved: (runId: string) => boolean) => Promise<T>,
    consume: (snapshot: T, wasRemoved: (runId: string) => boolean) => R | Promise<R>): Promise<R> {
    const removed = new Set<string>()
    const readers = this.pendingRunSnapshots.get(target) ?? new Set<Set<string>>()
    readers.add(removed)
    this.pendingRunSnapshots.set(target, readers)
    try {
      return await consume(await read(runId => removed.has(runId)), runId => removed.has(runId))
    } finally {
      readers.delete(removed)
      if (!readers.size) this.pendingRunSnapshots.delete(target)
    }
  }

  async listRuns(): Promise<AgentMuxRun[]> {
    this.requireConnected()
    return await this.withRunSnapshot(null, () => this.kernel.list(), (runs, wasRemoved) => runs.flatMap((run) => {
      const ref = runRef(run.runId)
      if (wasRemoved(run.runId) || this.registry.isRetiredRun(ref)) return []
      this.runPids.set(run.runId, run.pid)
      return [this.projectRun(run, this.registry.findByRun(ref))]
    }))
  }

  async runtimeProjection(): Promise<AgentMuxRuntimeProjection> {
    this.requireConnected()
    // A cold semantic owner may still be recovering lifecycle/handshake observations.
    // Read original durable bindings without replacing its active registry or adopting Runs.
    return await this.withRunSnapshot(null, wasRemoved => this.registry.withMetadataSnapshot('local', () => this.kernel.list(),
      (runs, currentSessions, retiredRuns, retiredSessions) => {
        // As in readAgentSessions(), only an actual unconfirmed creation may
        // supplement a missing durable binding; canonical identities take precedence.
        const started = this.registry.list().filter(session => session.hostId === 'local' && session.creation?.persistence === 'unconfirmed' &&
          !currentSessions.some(current => current.agentSessionId === session.agentSessionId))
        const sessions = [...currentSessions, ...started].map(session => this.projectSession(session))
        const byRun = new Map(sessions.map(session => [session.run.runId, session]))
        const retired = new Set([...retiredRuns, ...retiredSessions.map(session => session.run),
          ...sessions.flatMap(session => session.retiredRuns)].map(run => run.runId))
        const current = runs.flatMap(run => {
          if (wasRemoved(run.runId) || retired.has(run.runId) || this.registry.isRetiredRun(runRef(run.runId))) return []
          this.runPids.set(run.runId, run.pid)
          return [this.projectRun(run, byRun.get(run.runId))]
        })
        return { hostId: 'local', subjects: projectAgentMuxRuntimeSubjects('local', current, sessions) }
      }), projection => projection)
  }

  /**
   * Project one Runtime Subject from an exact target.
   *
   * A caller that already owns an Attachment should pass the Run returned by that Attachment. The
   * Run is then projected without another status round trip. Callers that only have a stable target
   * identity pay for one status request for that Run; neither path enumerates the retained Run set.
   */
  async runtimeSubject(
    target: AgentMuxRuntimeSubjectTarget,
    knownRun?: AgentMuxRun
  ): Promise<AgentMuxRuntimeSubject> {
    this.requireConnected()
    let agentSession: AgentMuxStoredAgentSession | undefined
    let runId: string
    if (target.kind === 'agent-session') {
      agentSession = this.requireAgentSession(target.agentSessionId)
      runId = agentSession.run.runId
    } else {
      runId = target.runId
    }
    const run = knownRun ?? this.projectRun(
      await this.kernel.status(runId),
      agentSession
    )
    const subjectId = target.kind === 'agent-session'
      ? `agent:local:${target.agentSessionId}`
      : `terminal:local:${target.runId}`
    const [subject] = projectAgentMuxRuntimeSubjects(
      'local',
      [run],
      agentSession ? [this.projectSession(agentSession)] : [],
      [{
        subjectId,
        target: target.kind === 'agent-session'
          ? { kind: 'agent-session', agentSessionId: target.agentSessionId }
          : { kind: 'terminal-run', run: { runId: target.runId } }
      }]
    )
    if (!subject) throw new AgentMuxError(`Runtime subject is not available: ${subjectId}`, 'UNKNOWN_RUNTIME_SUBJECT_TARGET')
    return subject
  }

  async statusAgent(agentSessionId: string): Promise<AgentMuxAgentRuntimeStatus> {
    this.requireConnected()
    await this.resolveRawAgentSession(agentSessionId)
    const durable = await this.currentStoredAgentSession(agentSessionId)
    // The SessionStore enforces durable Run uniqueness; this exact refresh also
    // checks the original registry bindings before observing that one Run.
    let session: AgentMuxAgentSession = this.projectSession(await this.registry.refresh(agentSessionId, durable.run))
    const run = await this.requireCurrentAgentRun(session)
    if (run.state.type === 'running') {
      // Exact physical facts are already confirmed. The existing native observer owns
      // its cancellation, transcript receipts and scoped unavailable diagnostic.
      await this.ensureTerminalFrontendObservation(session)
      void this.ensureNativeStatusObservation(session).catch(error => this.publishNativeStatusFailure(session, error))
      session = this.projectSession(this.requireAgentSession(agentSessionId))
    }
    const projectedRun = this.projectRun(run, session)
    const provider = this.providers.get(session.providerId)
    const capabilities = { ...provider.catalog.capabilities }
    if (session.structuredPromptInput && this.acp.hasBinding(session.agentSessionId, session.run)) {
      capabilities.timeline = 'streaming'
      capabilities.permission = 'respond'
    }
    // 三条轴的观察合同：语义活性优先取 Session 自己声明的 semanticStatus（它带 native-hook/acp 来源，
    // 以及那条声明的观察时刻）；缺席时如实退回进程投影这条中性事实（source `run-process`），绝不伪造一条
    // 活动声明。就绪性读 pendingInteraction（卡在待答请求上）与终端能力降级（握手未确认）。
    const status = (projectedRun.state === 'running' ? currentAgentSemanticStatus(session.semanticStatus) : undefined) ?? {
      state: runDisplayState(projectedRun),
      source: 'run-process' as const,
      observedAt: projectedRun.observedAt
    }
    const observation = observeAgent({
      process: projectedRun.state,
      status,
      retainedStatus: session.semanticStatus,
      currentActivity: session.currentActivity,
      mainSessionActivity: session.mainSessionActivity,
      ...(subagentScopeMatches(session.nativeSubagents, session) ? { subagentSessions: session.nativeSubagents } : {}),
      timelineCapability: capabilities.timeline,
      awaitingRequest: agentInteractionActiveRequest(session.pendingInteraction) !== undefined,
      terminalCapabilityUnverified: session.terminalCapability !== undefined || session.terminalFrontend !== undefined && session.terminalFrontend.state !== 'attached'
    }, Date.now())
    const interactionResponseUnavailableReason = session.pendingInteraction && agentInteractionResponseUnavailableReason(session.pendingInteraction)
    return {
      session: structuredClone(session),
      run: projectedRun,
      capabilities,
      observation,
      ...(interactionResponseUnavailableReason ? { interactionResponseUnavailableReason } : {})
    }
  }

  private executionHelpers?: AgentExecutionHelperStore
  private executionHelperStore(): AgentExecutionHelperStore {
    return this.executionHelpers ??= new AgentExecutionHelperStore(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory)
  }

  private workspaceDirectory?: AgentWorkspaceDirectory
  private agentWorkspaceDirectory(): AgentWorkspaceDirectory {
    if (!(this.store instanceof AgentMuxFileAgentSessionStore) || !this.creationAuthority) {
      throw new AgentMuxError('This Core cannot prove its file-backed Agent workspace namespace and semantic Runtime.', 'CONTROL_UNAVAILABLE')
    }
    return this.workspaceDirectory ??= new AgentWorkspaceDirectory(this.store.path, this.creationAuthority.runtimeId)
  }

  private ownedFrontendWorkspace(input: import('./agent-execution-helper.js').AgentExecutionHelperInput): AgentWorkspaceDirectory | null {
    if (input.role !== 'frontend' || !input.toolExecution || !input.agentSessionId ||
        !(this.store instanceof AgentMuxFileAgentSessionStore) || !this.creationAuthority) return null
    const owner = this.agentWorkspaceDirectory()
    return owner.locate(input.agentSessionId).agentWorkspace.workspacePath === input.workspacePath ? owner : null
  }

  private frontendBindingMatches(input: import('./agent-execution-helper.js').AgentExecutionHelperInput, providerId: string,
    agentSessionId: string, workspacePath: string, toolExecution: import('./agent-tool-execution.js').AgentToolExecutionBinding): boolean {
    return input.providerId === providerId && input.agentSessionId === agentSessionId &&
      input.workspacePath === workspacePath && isDeepStrictEqual(input.toolExecution, toolExecution)
  }

  private async validateOwnedAgentCreation(input: Pick<AgentMuxAgentCreateInput, 'providerId' | 'workspacePath' | 'toolExecution'>, agentSessionId: string): Promise<string | undefined> {
    if (!input.toolExecution || !(this.store instanceof AgentMuxFileAgentSessionStore) || !this.creationAuthority) return undefined
    const owner = this.agentWorkspaceDirectory()
    const requestedPath = owner.locate(agentSessionId).agentWorkspace.workspacePath
    const original = await this.executionHelperStore().read(input.toolExecution.bindingId, 'frontend')
    const originalPath = original?.input.agentSessionId
      ? owner.locate(original.input.agentSessionId).agentWorkspace.workspacePath
      : undefined
    const requestedOwned = input.workspacePath === requestedPath
    const retainedOwned = original ? original.input.workspacePath === originalPath : false
    if (!requestedOwned && !retainedOwned) return undefined
    if (!original) {
      if (requestedOwned) throw new AgentMuxError('The exact Core-owned workspace has no retained frontend preparation; no Provider or Agent was started.', 'EXECUTION_HELPER_UNAVAILABLE')
      return undefined
    }
    if (!this.frontendBindingMatches(original.input, input.providerId, agentSessionId, input.workspacePath, input.toolExecution)) {
      throw new AgentMuxError('The requested tool resource differs from the original frontend binding.', 'EXECUTION_BINDING_MISMATCH')
    }
    return await owner.validate(agentSessionId, input.workspacePath)
  }

  private async prepareToolExecutionLaunch(provider: import('./agent-provider.js').AgentProvider, plan: import('./types.js').AgentLaunchPlan,
    binding: import('./agent-tool-execution.js').AgentToolExecutionBinding, launchWorkspacePath: string, agentSessionId: string, invocation?: { lifecycleOperationId: string; capability: string }): Promise<import('./types.js').AgentLaunchPlan> {
    binding = parseAgentToolExecutionBinding(binding)
    if (!provider.prepareToolExecutionLaunch) throw new AgentMuxError('This Provider has no qualified native tool execution launch.', 'EXECUTION_PROVIDER_UNSUPPORTED')
    const original = await this.executionHelperStore().read(binding.bindingId, 'frontend')
    if (!original || !this.frontendBindingMatches(original.input, provider.id, agentSessionId, launchWorkspacePath, binding))
      throw new AgentMuxError('The requested tool resource differs from the original frontend binding.', 'EXECUTION_BINDING_MISMATCH')
    const endpoint = await this.executionHelperStore().pinFrontend(binding.bindingId, async record => {
      const run = await this.inspectPreparedTerminal(record.preparation.prepared)
      if (!run || run.state !== 'running') throw new AgentMuxError('The original frontend helper is not confirmed running; no replacement was started.', 'EXECUTION_HELPER_UNAVAILABLE')
      return { runId: run.runId, ownerInstanceId: this.runtimeIdentity().instanceId,
        url: await this.readExecutionFrontendEndpoint(run.runId) }
    })
    if (this.runtimeIdentity().instanceId !== endpoint.ownerInstanceId) throw new AgentMuxError('The original execution helper Runtime is unavailable.', 'EXECUTION_RUNTIME_CHANGED')
    const run = await this.inspectPreparedTerminal(original.preparation.prepared, { runId: endpoint.runId })
    if (!run || run.state !== 'running') throw new AgentMuxError('The original execution helper is unavailable; the original Session remains retained.', 'EXECUTION_HELPER_UNAVAILABLE')
    const ownedWorkspace = await this.validateOwnedAgentCreation({ providerId: provider.id, workspacePath: launchWorkspacePath, toolExecution: binding }, agentSessionId)
    const assertWorkspace = ownedWorkspace ? async () => {
      await this.validateOwnedAgentCreation({ providerId: provider.id, workspacePath: launchWorkspacePath, toolExecution: binding }, agentSessionId)
    } : undefined
    return await provider.prepareToolExecutionLaunch(plan, { binding, url: endpoint.url, launchWorkspacePath,
      ...(assertWorkspace ? { assertWorkspace } : {}),
      ...(invocation ? { invocation: { agentSessionId, lifecycleOperationId: invocation.lifecycleOperationId, capability: invocation.capability,
        endpointPath: this.controlSocketPath, runtimeId: (await this.agentCreationAuthority()).runtimeId,
        ctxmuxInstanceId: this.runtimeIdentity().instanceId } } : {}) })
  }

  private async readExecutionFrontendEndpoint(runId: string): Promise<string> {
    let revision = 0, wake: (() => void) | undefined
    const release = this.onRunEvent(runId, () => { revision++; wake?.() }, { observeMessages: false })
    let timer: ReturnType<typeof setTimeout>
    const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new AgentMuxError(
      'The original helper endpoint is not yet observed. Inspect the retained binding; no replacement was started.', 'EXECUTION_HELPER_UNAVAILABLE')), 5_000) })
    try {
      while (true) {
        const observed = revision
        const replay = await Promise.race([this.readRunReplay({ runId }, 0, 'raw'), deadline])
        if (replay.gap) throw new AgentMuxError('The original frontend endpoint receipt is unavailable; its Run was preserved.', 'EXECUTION_PROTOCOL_GAP')
        if (replay.run.runId !== runId || replay.run.state !== 'running') throw new AgentMuxError('The original frontend helper is not confirmed running.', 'EXECUTION_HELPER_UNAVAILABLE')
        const parts: Uint8Array[] = []
        let bytes = 0, cursor = 0
        for (const chunk of replay.replay) {
          if (chunk.startByte !== cursor) throw new AgentMuxError('The original helper endpoint receipt is not contiguous.', 'EXECUTION_PROTOCOL_GAP')
          const data = Buffer.from(chunk.dataBytes), newline = data.indexOf(10)
          const part = newline < 0 ? data : data.subarray(0, newline)
          parts.push(part); bytes += part.length; cursor = chunk.endByte
          if (bytes > 4096) throw new AgentMuxError('The original helper has no bounded endpoint receipt.', 'EXECUTION_HELPER_UNAVAILABLE')
          if (newline < 0) continue
          const frame = JSON.parse(Buffer.concat(parts, bytes).toString('utf8')) as { type?: unknown; url?: unknown }
          if (frame.type !== 'ready' || typeof frame.url !== 'string') throw new AgentMuxError('The original helper has not confirmed its endpoint.', 'EXECUTION_HELPER_UNAVAILABLE')
          return frame.url
        }
        if (observed !== revision) continue
        await Promise.race([new Promise<void>(resolve => { wake = resolve; if (observed !== revision) resolve() }), deadline])
        wake = undefined
      }
    } finally { clearTimeout(timer!); release() }
  }

  /** Inspect the exact resource owner's retained operation; no native action or replay. */
  async inspectAgentExecutionOperation(key: import('./agent-execution/journal.js').AgentExecutionOperationKey): Promise<import('./agent-execution/journal.js').AgentExecutionOperation | null> {
    key = structuredClone(key)
    safeId(key.bindingId, 'Execution binding id')
    safeId(key.streamGeneration, 'Execution stream generation')
    const original = await this.executionHelperStore().read(key.bindingId, 'executor')
    if (!original?.preparation.journalIdentity || original.input.grant?.bindingId !== key.bindingId)
      throw new AgentMuxError('The original resource execution preparation is unavailable; no empty journal was substituted.', 'EXECUTION_HELPER_UNAVAILABLE')
    return await AgentExecutionJournal.inspectRetained(join(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory,
      'agent-execution', key.bindingId), key, original.preparation.journalIdentity)
  }

  /** Prepare a Provider helper on this exact Host; no child is started here. */
  /** In-process project Coordinator access to the existing private executor launch. */
  async readProjectExecutionHelperPreparation(bindingId: string, workspacePath: string, agentSessionId: string): Promise<import('./agent-execution-helper.js').AgentExecutionHelperPreparation> {
    const record = await this.executionHelperStore().read(bindingId, 'executor')
    if (!record || record.input.workspacePath !== workspacePath || record.input.agentSessionId !== agentSessionId ||
      record.input.grant?.bindingId !== bindingId || !record.preparation.journalIdentity)
      throw new AgentMuxError('The original project executor preparation and journal are unconfirmed.', 'EXECUTION_PROJECT_RECOVERY_UNCONFIRMED')
    return record.preparation
  }

  async prepareAgentExecutionHelper(input: import('./agent-execution-helper.js').AgentExecutionHelperInput): Promise<import('./agent-execution-helper.js').AgentExecutionHelperPreparation> {
    input = structuredClone(input)
    safeId(input.bindingId, 'Execution binding id')
    safeId(input.createOperationId, 'Execution helper creation id')
    if (!['frontend', 'executor'].includes(input.role) || typeof input.workspacePath !== 'string' || !input.workspacePath || input.workspacePath.includes('\0'))
      throw new AgentMuxError('The exact helper role and workspace are required.', 'INVALID_EXECUTION_BINDING')
    if (input.role === 'executor' && (input.grant?.scope !== 'host-user' || input.grant.bindingId !== input.bindingId))
      throw new AgentMuxError('This resource Host has no authorization for the selected execution binding.', 'EXECUTION_RESOURCE_NOT_AUTHORIZED')
    const provider = this.providers.get(input.providerId)
    if (!provider.prepareExecutionHelper) throw new AgentMuxError('This Provider has no qualified native tool execution transport.', 'EXECUTION_PROVIDER_UNSUPPORTED')
    if (input.role === 'frontend') {
      if (!provider.prepareToolExecutionLaunch) throw new AgentMuxError('This Provider has no qualified native tool execution launch.', 'EXECUTION_PROVIDER_UNSUPPORTED')
      safeId(input.agentSessionId ?? '', 'Original execution Agent Session id')
      input.toolExecution = parseAgentToolExecutionBinding(input.toolExecution)
      if (input.toolExecution.bindingId !== input.bindingId) throw new AgentMuxError('Frontend and resource binding identities differ.', 'EXECUTION_BINDING_MISMATCH')
    }
    const workspaceOwner = this.ownedFrontendWorkspace(input)
    return await this.retainExecutionDirectoryIntent(input.workspacePath, () => this.executionHelperStore().prepare(input, async () => {
      const journalDirectory = join(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory, 'agent-execution', input.bindingId)
      let journalIdentity: string | undefined
      if (input.role === 'executor') {
        const journal = await AgentExecutionJournal.open(journalDirectory)
        try { journalIdentity = journal.identity } finally { await journal.close() }
      }
      const plan = await provider.prepareExecutionHelper!({ ...input, executable: provider.executable, journalDirectory,
        ...(journalIdentity ? { journalIdentity } : {}) })
      const launch = await executionHelperTerminalLaunch(plan, { journalDirectory, role: input.role })
      const prepared = await this.prepareTerminal({ workspacePath: input.workspacePath, createOperationId: input.createOperationId,
        command: launch.command, args: launch.args, env: launch.env })
      return { bindingId: input.bindingId, role: input.role, providerId: input.providerId, prepared,
        ...(plan.notices === undefined ? {} : { notices: parseAgentExecutionNotices(plan.notices, { providerId: input.providerId, role: input.role }) }), ...(journalIdentity ? { journalIdentity } : {}) }
    }, async (write, admission) => {
      const writeOwned = async () => {
        if (workspaceOwner) await workspaceOwner.admit(input.agentSessionId!, input.workspacePath, admission.phase)
        return await write()
      }
      return admission.phase === 'first'
        ? await this.withExecutionDirectoryAdmission(input.workspacePath, writeOwned)
        : await writeOwned()
    }))
  }

  /** Capture this Host's complete launch request without starting or observing a Run. */
  async prepareTerminal(input: AgentMuxTerminalCreateInput): Promise<AgentMuxPreparedTerminal> {
    input = structuredClone(input)
    await this.prepareExecutionEnvironment()
    const createOperationId = input.createOperationId ?? mintObjectId()
    return parsePreparedTerminal({
      createOperationId,
      workspacePath: input.workspacePath,
      launch: JSON.stringify({ createOperationId, request: this.kernel.prepareStart({
        program: input.command ?? process.env.SHELL ?? '/bin/sh',
        args: input.args ?? [], cwd: input.workspacePath,
        env: terminalEnvironment({ ...input.env, AGENTMUX_MESSAGE_QUEUE_PATH: this.messageQueue.path,
          AGENTMUX_LIFECYCLE_OPERATION_ID: createOperationId }, this.agentSessionStorePath()),
        ...(input.cols === undefined ? {} : { cols: input.cols }),
        ...(input.rows === undefined ? {} : { rows: input.rows })
      }) })
    })
  }

  async createTerminal(input: AgentMuxTerminalCreateInput): Promise<AgentMuxRun> {
    this.requireConnected()
    return await this.withExecutionDirectoryAdmission(input.workspacePath, async () => await this.createPreparedTerminal(await this.prepareTerminal(input)))
  }

  /** One durable raw-Terminal recovery owner, shared by Desktop, SDK and public RPC. */
  async recoverTerminal(value: AgentMuxTerminalRecoveryInput): Promise<AgentMuxTerminalRecoveryResult> {
    this.requireConnected()
    const input = parseTerminalRecoveryInput(value)
    const owner = this.terminalRecoveryOwner()
    if (input.action === 'inspect') return await owner.recover(input)
    return await this.retainExecutionDirectoryIntent(input.workspacePath, () => owner.recover(input))
  }

  private nativeCreationAdmissionInstance: NativeCreationAdmission | undefined
  private nativeCreationAdmission(): NativeCreationAdmission {
    return this.nativeCreationAdmissionInstance ??= new NativeCreationAdmission(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory)
  }
  private terminalRecoveryOwner(): TerminalRecoveryOwner {
    if (this.terminalRecoveryOwnerInstance) return this.terminalRecoveryOwnerInstance
    const rawOwnership = (ref: AgentMuxRunRef) => this.assertRawTerminal({ runId: ref.runId })
    const agentCreationKeyRole = async (key: string) => {
      if (!this.store.agentCreationKeyRole) throw new AgentMuxError('Original Agent creation-key reads are unsupported; no retirement was submitted.', 'AGENT_CREATION_ROLE_UNCONFIRMED')
      return await this.store.agentCreationKeyRole(key)
    }
    const owner = new TerminalRecoveryOwner(join(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory, 'terminal-recoveries'), {
      directoryAdmission: (cwd, write) => this.withExecutionDirectoryAdmission(cwd, write),
      runtime: () => this.terminalCreationRuntimeIdentity(),
      assertNoAgentKey: async (key,rawRetained)=>{
        const role = await agentCreationKeyRole(key)
        if (role === 'agent') throw new AgentMuxError('This original creation key is Agent-owned. The Agent and reservation are retained.', 'RUN_KIND_MISMATCH')
        if (role === 'unknown' && !rawRetained) throw new AgentMuxError('Original Agent creation-key coverage is incomplete; no retirement was submitted. The original key is retained.', 'AGENT_CREATION_ROLE_UNCONFIRMED')
      },
      agentCreationKeyRole,
      retireKey: async (key,runtime)=>{
        const value=await this.kernel.retireOriginalCreationKey(key,runtime)
        if(value.outcome==='retired')return value
        await rawOwnership(value.run)
        return {...value,run:this.projectRun(value.run)}
      },
      observeRetirementKey: (key,runtime)=>this.kernel.observePreparedStartRetirement(key,runtime),
      original: async request => {
        await rawOwnership(request.expectedRun)
        let run: CtxmuxAdapterRun
        try { run = await this.kernel.status(request.expectedRun.runId) }
        catch (error) { if (error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found') return null; throw error }
        if (run.runId !== request.expectedRun.runId || run.workspacePath !== request.workspacePath)
          throw new AgentMuxError('The original Terminal Run or execution directory does not match this recovery.', 'TERMINAL_RECOVERY_TARGET_MISMATCH')
        return this.projectRun(run)
      },
      prepare: async (createOperationId, workspacePath) => await this.prepareTerminal({ createOperationId, workspacePath }),
      start: (prepared, runtime) => this.startPreparedTerminalNative(prepared, runtime),
      inspectCreation: async operationId => {
        const observed = await this.kernel.inspectRetainedStart(operationId)
        if (!observed) return null
        await rawOwnership(observed.run)
        return { ...observed, run: this.projectRun(observed.run) }
      },
      notice: (operationId, run, observedAt, stage) => this.publisher.publish({ type: 'agent-error', code: 'TERMINAL_CREATION_SAVE_UNCONFIRMED',
        message: `At ${new Date(observedAt).toISOString()}, this ${stage === 'retirement' ? 'creation retirement receipt' : 'creation handoff'} save observation was unconfirmed. The original Run was obtained and remains usable. Read its current result with terminal creation inspect; original operation ID (data): ${JSON.stringify(operationId)}.`,
        evidence: { source: 'agentmux', observedAt, run: { runId: run.runId } } }),
      inspect: async (prepared, ref) => { const run = await this.inspectPreparedTerminalNative(prepared, ref); if (run) await rawOwnership(run); return run },
      retire: (prepared, runtime) => this.retirePreparedTerminalCreationNative(prepared, runtime),
      observeRetirement: (prepared, runtime) => this.observePreparedTerminalCreationRetirementNative(prepared, runtime)
    }, this.nativeCreationAdmission())
    this.terminalRecoveryOwnerInstance = owner
    return owner
  }

  async createPreparedTerminal(input: AgentMuxPreparedTerminal): Promise<AgentMuxRun> {
    const prepared = parsePreparedTerminal(input)
    this.requireConnected()
    // Retain the direct SDK intent before the initial owner's durable admission awaits.
    return await this.withExecutionDirectoryAdmission(prepared.workspacePath, () => this.terminalRecoveryOwner().createInitial(prepared))
  }

  /** In-process Core only. The frozen project instance is checked at Native Start. */
  async startPreparedProjectExecutor(input: AgentMuxPreparedTerminal, expectedInstanceId: string): Promise<AgentMuxRun> {
    const prepared = parsePreparedTerminal(input)
    return await this.withExecutionDirectoryAdmission(prepared.workspacePath,
      () => this.terminalRecoveryOwner().createInitial(prepared, expectedInstanceId))
  }

  async reconcilePreparedProjectExecutor(input: AgentMuxPreparedTerminal,
    expectedInstanceId: string): Promise<'not-admitted' | 'retired' | 'terminal'> {
    const prepared = parsePreparedTerminal(input), owner = this.terminalRecoveryOwner()
    const current = this.terminalCreationRuntimeIdentity()
    if (current.instanceId === expectedInstanceId) throw new AgentMuxError('The original project Start instance still serves this Runtime.', 'EXECUTION_PROJECT_RECOVERY_UNCONFIRMED')
    const fact = await owner.inspectInitial(prepared.createOperationId, current.runtimeId)
    if (!fact.known) return 'not-admitted' // The exact admission marker always precedes Native Start.
    if (!fact.admission) throw new AgentMuxError('The original project Start admission is unconfirmed.', 'EXECUTION_PROJECT_RECOVERY_UNCONFIRMED')
    const original = fact.admission.runtime
    if (original.instanceId !== expectedInstanceId || fact.admission.workspacePath !== prepared.workspacePath)
      throw new AgentMuxError('The retained project Start has another original target.', 'EXECUTION_PROJECT_RECOVERY_UNCONFIRMED')
    const retired = await owner.retireInitialPrepared(prepared, original)
    if (retired.outcome === 'retired') return 'retired'
    if (retired.run.state === 'exited' || retired.run.state === 'interrupted') return 'terminal'
    throw new AgentMuxError('The original project Start still has a retained nonterminal Run.', 'EXECUTION_PROJECT_RECOVERY_UNCONFIRMED')
  }

  async retireTerminalCreation(value: import('./terminal-creation.js').TerminalCreationRetire): Promise<TerminalCreationInspection> {
    const input=parseTerminalCreationRetire(value)
    if(input.hostId!=='local') throw new AgentMuxError('Use the original Terminal execution Host.','INVALID_CONTROL_REQUEST')
    return await this.terminalRecoveryOwner().retireInitial(input.operationId,input.runtimeId)
  }

  async inspectTerminalCreation(value: TerminalCreationInspect): Promise<TerminalCreationInspection> {
    const input = parseTerminalCreationInspect(value)
    if (input.hostId !== 'local') throw new AgentMuxError('Read this creation at its original execution Core.', 'INVALID_CONTROL_REQUEST')
    return await this.terminalRecoveryOwner().inspectInitial(input.operationId, input.runtimeId, input.includeRetirementBlocker)
  }

  private async startPreparedTerminalNative(input: AgentMuxPreparedTerminal, initialRuntime?: AgentMuxCreationRuntime): Promise<AgentMuxRun> {
    const { prepared, request } = decodePreparedRun(input, 'INVALID_TERMINAL_PREPARATION')
    this.requireConnected()
    return await this.withExecutionDirectoryAdmission(prepared.workspacePath, async () => {
      if (initialRuntime && !isDeepStrictEqual(this.terminalCreationRuntimeIdentity(), initialRuntime)) throw new AgentMuxError('The original initial Start owner changed during admission. Its key remains unconfirmed; no Start was submitted.', 'TERMINAL_INITIAL_RUNTIME_CHANGED')
      const run = await (initialRuntime ? this.kernel.startPrepared(request, prepared.createOperationId, initialRuntime) : this.kernel.startPrepared(request, prepared.createOperationId))
      this.runPids.set(run.runId, run.pid)
      const projected = this.projectRun(run)
      this.publisher.publishRunState(projected)
      return projected
    })
  }

  /** Without an exact ref, null means unconfirmed. With a ref, null confirms that original Run is absent. Never submits Start. */
  async inspectPreparedTerminal(input: AgentMuxPreparedTerminal, ref?: AgentMuxRunRef): Promise<AgentMuxRun | null> {
    return await this.terminalRecoveryOwner().inspectInitialPrepared(input, ref)
  }

  private async inspectPreparedTerminalNative(input: AgentMuxPreparedTerminal, ref?: AgentMuxRunRef): Promise<AgentMuxRun | null> {
    const { prepared, request } = decodePreparedRun(input, 'INVALID_TERMINAL_PREPARATION')
    this.requireConnected()
    const run = await this.kernel.inspectPreparedStart(request, prepared.createOperationId, ref?.runId)
    if (!run) return null
    if (this.registry.findByRun(runRef(run.runId))) throw new AgentMuxError(
      'The original terminal creation belongs to an Agent Session.', 'RUN_KIND_MISMATCH')
    return this.projectRun(run)
  }

  terminalCreationRuntimeIdentity(): AgentMuxCreationRuntime { this.requireConnected(); return this.kernel.creationRuntimeIdentity() }

  async retirePreparedTerminalCreation(input: AgentMuxPreparedTerminal, runtime: AgentMuxCreationRuntime): Promise<AgentMuxTerminalCreationRetirement> {
    return await this.terminalRecoveryOwner().retireInitialPrepared(input, runtime)
  }

  private async retirePreparedTerminalCreationNative(input: AgentMuxPreparedTerminal, runtime: AgentMuxCreationRuntime): Promise<AgentMuxTerminalCreationRetirement> {
    const { prepared, request } = decodePreparedRun(input, 'INVALID_TERMINAL_PREPARATION')
    this.requireConnected()
    const result = await this.kernel.retirePreparedStart(request, prepared.createOperationId, runtime)
    if (result.outcome === 'retired') return result
    if (this.registry.findByRun(runRef(result.run.runId))) throw new AgentMuxError(
      'The original terminal creation belongs to an Agent Session. Its Run was preserved.', 'RUN_KIND_MISMATCH')
    return { ...result, run: this.projectRun(result.run) }
  }

  async observePreparedTerminalCreationRetirement(input: AgentMuxPreparedTerminal, runtime: AgentMuxCreationRuntime): Promise<AgentMuxTerminalCreationRetirementObservation> {
    return await this.terminalRecoveryOwner().observeInitialRetirement(input, runtime)
  }

  private async observePreparedTerminalCreationRetirementNative(input: AgentMuxPreparedTerminal, runtime: AgentMuxCreationRuntime): Promise<AgentMuxTerminalCreationRetirementObservation> {
    const { prepared } = decodePreparedRun(input, 'INVALID_TERMINAL_PREPARATION')
    this.requireConnected()
    return await this.kernel.observePreparedStartRetirement(prepared.createOperationId, runtime)
  }

  /** Classify persisted Agent ownership once per read, never per output chunk. */
  private async originalAgentRunIds(): Promise<Set<string>> {
    const [sessions, retired, retiredRuns] = await Promise.all([loadAgentSessionMetadata(this.store), this.store.loadRetiredAgentSessions(), this.store.loadRetiredRuns()])
    return new Set([...sessions.flatMap(s => [s.run.runId, ...s.retiredRuns.map(r => r.runId)]),
      ...retired.map(s => s.run.runId), ...retiredRuns.map(r => r.runId)])
  }
  private async assertRawTerminal(ref: AgentMuxRunRef): Promise<void> {
    if (this.registry.findByRun(ref) || this.registry.isRetiredRun(ref) || await this.store.hasAgentRun(ref) ||
      this.registry.findByRun(ref) || this.registry.isRetiredRun(ref))
      throw new AgentMuxError('This Run belongs to an Agent Session. Use its original semantic owner.', 'RUN_KIND_MISMATCH')
  }

  async listTerminals(input: { cursor?: import('./terminal-observation.js').TerminalListCursor; limit: number }): Promise<{
    runtime: import('./terminal-creation-retirement.js').AgentMuxCreationRuntime;
    items: import('./terminal-observation.js').TerminalInspection[]; nextCursor: string | null
  }> {
    this.requireConnected()
    const runtime = this.terminalCreationRuntimeIdentity()
    if (input.cursor && (runtime.runtimeId !== input.cursor.runtimeId || runtime.instanceId !== input.cursor.ownerInstanceId))
      throw new AgentMuxError('The original Terminal page owner changed. Begin a new listing; original Runs remain available.', 'TERMINAL_CURSOR_EXPIRED')
    const agentRuns = await this.originalAgentRunIds(), page = await this.kernel.listPage(input.cursor?.afterRunId ?? null, input.limit)
    if (this.terminalCreationRuntimeIdentity().instanceId !== runtime.instanceId)
      throw new AgentMuxError('The original Terminal page owner changed.', 'TERMINAL_RUNTIME_MISMATCH')
    const items = page.runs.flatMap(run => agentRuns.has(run.runId) || this.registry.findByRun({ runId: run.runId }) || this.registry.isRetiredRun({ runId: run.runId })
      ? [] : [{ runtime, run: this.projectRun(run), firstAvailableByte: run.firstAvailableByte }])
    return { runtime, items, nextCursor: page.nextCursor }
  }

  async inspectTerminal(target: { runtimeId: string; run: AgentMuxRunRef }): Promise<import('./terminal-observation.js').TerminalInspection> {
    this.requireConnected()
    const runtime = this.terminalCreationRuntimeIdentity()
    if (runtime.runtimeId !== target.runtimeId) throw new AgentMuxError('The original Terminal Runtime changed.', 'TERMINAL_RUNTIME_MISMATCH')
    await this.assertRawTerminal(target.run)
    const run = await this.kernel.status(target.run.runId)
    if (run.runId !== target.run.runId) throw new AgentMuxError('Terminal status returned another Run.', 'CONTROL_PROTOCOL_ERROR')
    if (this.terminalCreationRuntimeIdentity().instanceId !== runtime.instanceId) throw new AgentMuxError('The original Terminal observation owner changed.', 'TERMINAL_RUNTIME_MISMATCH')
    return { runtime, run: this.projectRun(run), firstAvailableByte: run.firstAvailableByte }
  }

  /** A private output lease; closing it never detaches the visible Terminal. */
  async observeTerminalOutput(target: { runtimeId: string; run: AgentMuxRunRef }, afterByte: number,
    listener: (event: import('./ctxmux-run-adapter.js').CtxmuxAdapterObservationEvent) => void): Promise<import('./terminal-observation.js').TerminalInspection & {
      replay: AgentMuxRunDataEvent[]; gap: import('./types.js').AgentMuxRunReplayGap | null; close(): Promise<void>
    }> {
    const original = await this.inspectTerminal(target)
    const observation = await this.kernel.observeOutput(target.run.runId, afterByte, listener)
    try {
      if (observation.run.runId !== target.run.runId || this.terminalCreationRuntimeIdentity().instanceId !== original.runtime.instanceId)
        throw new AgentMuxError('The original Terminal output owner changed.', 'TERMINAL_RUNTIME_MISMATCH')
      await this.assertRawTerminal(target.run)
      return { runtime: original.runtime, run: this.projectRun(observation.run), firstAvailableByte: observation.run.firstAvailableByte,
        replay: observation.replay, gap: observation.gap, close: observation.close }
    } catch (error) { await observation.close(); throw error }
  }

  async attachTerminal(runId: string, afterByte = 0, view: AgentMuxRunAttachmentView = 'raw'): Promise<AgentMuxRunAttachment> {
    return await this.attachTerminalRun(runId, afterByte, view)
  }

  private async attachTerminalRun(runId: string, afterByte: number, view: AgentMuxRunAttachmentView,
    observationOrigin?: AgentMuxObservationOrigin): Promise<AgentMuxRunAttachment> {
    this.requireConnected()
    return await this.withRunSnapshot(runId, () => this.kernel.attach(runId, afterByte, observationOrigin ? snapshot => {
      if (snapshot.run.runId !== runId || this.registry.findByRun(runRef(runId))) {
        throw new AgentMuxError('Terminal refresh returned another Run or Session.', 'STALE_AGENT_SESSION_BINDING')
      }
    } : undefined, view, Boolean(observationOrigin)), async (attached, wasRemoved) => {
      if (wasRemoved(runId)) {
        await this.kernel.detach(runId)
        throw new AgentMuxError('Terminal Run was removed while its Attachment was being read.', 'CTXMUX_run_not_found')
      }
      if (this.registry.findByRun(runRef(runId))) {
        await this.kernel.detach(runId)
        throw new AgentMuxError('Requested Run belongs to an Agent Session.', 'RUN_KIND_MISMATCH')
      }
      this.runPids.set(runId, attached.run.pid)
      const run = this.projectRun(attached.run)
      this.publisher.publishRunState(run, undefined, observationOrigin)
      return { ...attached, run }
    })
  }

  /** Read a fresh exact continuation, restoring an unavailable live owner without disturbing existing readers or Input. */
  async refreshRunAttachment(ref: AgentMuxRunRef, afterByte = 0,
    view: AgentMuxRunAttachmentView = 'raw', operationId: string = mintObjectId()): Promise<AgentMuxRunAttachment> {
    this.requireConnected()
    safeId(operationId, 'Attachment refresh operation id')
    if (this.registry.isRetiredRun(ref)) throw new AgentMuxError('Retired Agent Run cannot be refreshed.', 'STALE_AGENT_SESSION_BINDING')
    const observationOrigin: AgentMuxObservationOrigin = { kind: 'attachment-refresh', operationId, run: { ...ref } }
    const agent = this.registry.findByRun(ref)
    if (!agent) return await this.attachTerminalRun(ref.runId, afterByte, view, observationOrigin)
    const { session, attached } = await this.attachAgentRun(agent.agentSessionId, afterByte, undefined, view, observationOrigin)
    const run = this.projectRun(attached.run, session)
    this.publisher.publishRunState(run, session.agentSessionId, observationOrigin)
    return { ...attached, run }
  }

  async readRunReplay(ref: AgentMuxRunRef, afterByte = 0, view: AgentMuxRunAttachmentView = 'raw'): Promise<AgentMuxRunAttachment> {
    this.requireConnected()
    if (this.registry.isRetiredRun(ref)) {
      throw new AgentMuxError('Retired Agent Run replay is unavailable.', 'STALE_AGENT_SESSION_BINDING')
    }
    return await this.withRunSnapshot(ref.runId, () => this.kernel.replay(ref.runId, afterByte, view), (replay, wasRemoved) => {
      if (wasRemoved(ref.runId)) {
        throw new AgentMuxError('Run was removed while its replay was being read.', 'CTXMUX_run_not_found')
      }
      if (this.registry.isRetiredRun(ref)) {
        throw new AgentMuxError('Agent Run retired while its replay was being read.', 'STALE_AGENT_SESSION_BINDING')
      }
      this.runPids.set(ref.runId, replay.run.pid)
      return {
        ...replay,
        run: this.projectRun(replay.run, this.registry.findByRun(ref)),
      }
    })
  }

  /** Reclaim only an ended, unpinned terminal record; never force process or Attachment teardown. */
  async removeTerminal(ref: AgentMuxRunRef): Promise<void> {
    this.requireConnected()
    if (this.registry.findByRun(ref) || this.registry.isRetiredRun(ref)) {
      throw new AgentMuxError('Agent Session Run cannot be removed through the terminal API.', 'RUN_KIND_MISMATCH')
    }
    await this.kernel.remove(ref.runId)
    // A successful owner receipt invalidates only reads already in flight for this exact Run.
    for (const readers of [this.pendingRunSnapshots.get(null), this.pendingRunSnapshots.get(ref.runId)]) {
      for (const removed of readers ?? []) removed.add(ref.runId)
    }
    this.runPids.delete(ref.runId)
    this.endedRuns.delete(ref.runId)
    this.stopRequestedRuns.delete(ref.runId)
  }

  async releaseRunAttachment(ref: AgentMuxRunRef): Promise<void> {
    this.requireConnected()
    await this.kernel.detach(ref.runId)
  }

  /** Live terminal bytes use native ordering; durable operations use writeTerminal. */
  async writeTerminalBytes(
    ref: AgentMuxRunRef,
    data: AgentMuxRunInputData,
    observation?: InputObservationReference,
    context?: AgentRawInputCallContext
  ): Promise<AgentMuxRunInputAck> {
    this.requireConnected()
    const call = this.rawInputCall(context)
    const diagnostic = this.inputPerformance.begin({ sessionId: null, runId: ref.runId, kind: 'terminal',
      bytes: Buffer.byteLength(data), parent: readInputObservation(observation) })
    diagnostic.dequeue()
    try {
      if (data.length === 0) {
        await this.assertRawInputCurrent(call)
        diagnostic.settle(true)
        return { runId: ref.runId, appliedByteRange: null, acceptedThroughByte: null }
      }
      const accepted = await this.dispatchRawInput(ref.runId, data, call, diagnostic, () => {}, () => {})
      diagnostic.settle(true)
      return { runId: ref.runId, appliedByteRange: accepted.appliedByteRange, acceptedThroughByte: accepted.appliedByteRange.endByte }
    } catch (error) { diagnostic.settle(false); throw error }
  }

  async writeTerminal(
    ref: AgentMuxRunRef,
    operation: AgentMuxRunInputOperation,
    observation?: InputObservationReference,
    context?: AgentRawInputCallContext
  ): Promise<AgentMuxRunInputAck> {
    this.requireConnected()
    const call = this.rawInputCall(context)
    const diagnostic = this.inputPerformance.begin({ sessionId: null, runId: ref.runId, kind: 'terminal',
      bytes: typeof operation.data === 'string' ? Buffer.byteLength(operation.data) : operation.data.byteLength,
      parent: readInputObservation(observation), stage: 'operation' })
    try { const identity = this.runtimeIdentity(); diagnostic.executionOwner(operation.ownerInstanceId, identity.hostId) } catch { /* Read-only identity cannot gate input. */ }
    try {
      await this.assertRawInputCurrent(call)
      // This is the dispatch boundary. Cancellation afterward only ends the
      // caller's observation; the original native operation must settle once.
      call.check()
      const accepted = await diagnostic.measure('operation', () => diagnostic.measure('native-input', () => this.kernel.input(ref.runId, operation)))
      const acceptedThroughByte = accepted.run.acceptedInputBytes
      if (acceptedThroughByte === null) {
        throw new AgentMuxError('CtxMux omitted its accepted Input byte cursor.', 'CTXMUX_INPUT_CURSOR_MISSING')
      }
      if (accepted.run.runId !== ref.runId || accepted.appliedByteRange.startByte !== operation.expectedByte || accepted.appliedByteRange.endByte - accepted.appliedByteRange.startByte !== Buffer.byteLength(operation.data) || acceptedThroughByte < accepted.appliedByteRange.endByte)
        throw new AgentMuxError('The original Terminal byte ACK belongs to another operation.', 'CONTROL_PROTOCOL_ERROR')
      diagnostic.settle(true)
      return { runId: ref.runId, appliedByteRange: accepted.appliedByteRange, acceptedThroughByte }
    } catch (error) { diagnostic.settle(false); throw error }
  }

  async inspectTerminalControl(value: TerminalControlInspect): Promise<{ hostId: string; run: AgentMuxRunRef; operationId: string; operation: TerminalControlReceipt | null }> {
    const input = parseTerminalControlInspect(value)
    if (input.hostId !== 'local') throw new AgentMuxError('Inspect the exact original Terminal Core.', 'INVALID_CONTROL_REQUEST')
    const held = await this.runControlOperations().inspect(input.operationId)
    if (held && (held.action === 'agent-posture' || held.action === 'agent-configuration' || held.target.run.runId !== input.run.runId || input.runtimeId !== undefined && held.target.runtimeId !== input.runtimeId))
      throw new AgentMuxError('The original operation belongs to another raw target or action.', 'RUN_CONTROL_OPERATION_CONFLICT')
    return { hostId: 'local', run: { ...input.run }, operationId: input.operationId, operation: held as TerminalControlReceipt | null }
  }

  async controlTerminal(value: TerminalControlRequest, context: RunControlContext): Promise<TerminalControlReceipt> {
    const input = parseTerminalControl(value), actor = parseRunControlActor(context?.actor), operations = this.runControlOperations()
    const original = await operations.original(input, actor)
    if (original) return original
    if (input.target.hostId !== 'local') throw new AgentMuxError('Use the exact original Terminal Core.', 'INVALID_CONTROL_REQUEST')
    this.requireConnected()
    const runtime = this.terminalCreationRuntimeIdentity()
    const assertCurrent = async () => {
      context.requestSignal?.throwIfAborted(); await context.assertCurrent?.(); context.requestSignal?.throwIfAborted()
      const current = this.terminalCreationRuntimeIdentity()
      if (current.runtimeId !== input.target.runtimeId || current.instanceId !== input.ownerInstanceId || current.instanceId !== runtime.instanceId)
        throw new AgentMuxError('The original raw Terminal Native owner changed; original Runs are retained.', 'TERMINAL_RUNTIME_MISMATCH')
      await this.assertRawTerminal(input.target.run)
      context.requestSignal?.throwIfAborted(); await context.assertCurrent?.(); context.requestSignal?.throwIfAborted()
      if (this.terminalCreationRuntimeIdentity().instanceId !== runtime.instanceId) throw new AgentMuxError('The original Native owner changed before raw control.', 'TERMINAL_RUNTIME_MISMATCH')
    }
    await assertCurrent()
    if (input.action === 'terminal-input') {
      const status = await this.kernel.status(input.target.run.runId)
      if (status.runId !== input.target.run.runId || status.acceptedInputBytes !== input.expectedByte)
        throw new AgentMuxError('Keep the original input byte precondition; no refreshed cursor was substituted.', 'TERMINAL_INPUT_CURSOR_MISMATCH')
    }
    await operations.prepare(input, actor, runtime)
    await assertCurrent()
    const claim = await operations.claim(input, actor)
    if (!claim.dispatched) return claim.receipt
    try {
      await assertCurrent()
      let acknowledgement: NonNullable<TerminalControlReceipt['acknowledgement']>, outcome: 'applied' | 'no-op' = 'applied'
      if (input.action === 'terminal-input') {
        const bytes = terminalInputBytes(input.dataBase64)
        if (!bytes.byteLength) {
          outcome = 'no-op'; acknowledgement = { kind: 'input-noop', runId: input.target.run.runId, inputByte: input.expectedByte }
        } else {
          const ack = await this.writeTerminal(input.target.run, { ownerInstanceId: input.ownerInstanceId, operationId: claim.receipt.nativeOperationId!, expectedByte: input.expectedByte, data: bytes }, undefined,
            { ...(context.requestSignal ? { requestSignal: context.requestSignal } : {}), assertCurrent })
          acknowledgement = { kind: 'input', runId: ack.runId, appliedByteRange: ack.appliedByteRange!, acceptedThroughByte: ack.acceptedThroughByte! }
        }
      } else if (input.action === 'terminal-interrupt') {
        acknowledgement = { kind: 'interrupt', ...await this.kernel.interrupt(input.target.run.runId) }
      } else {
        const prepared = await this.prepareTerminalStop(input.target.run, claim.receipt.nativeOperationId!)
        if (prepared.ownerInstanceId !== input.ownerInstanceId) throw new AgentMuxError('The original Stop preparation changed Native owner.', 'TERMINAL_RUNTIME_MISMATCH')
        await assertCurrent()
        const stopped = await this.stopPreparedTerminal(prepared)
        if (stopped.kind === 'absent') { outcome = 'no-op'; acknowledgement = { kind: 'stop-absent', runId: stopped.runId } }
        else acknowledgement = { kind: 'stop', runId: stopped.runId, disposition: stopped.disposition, state: stopped.state }
      }
      return parseTerminalControlResult(await operations.settle(input, actor, claim.receipt, { outcome, acknowledgement }), input)
    } catch (error) {
      const notApplied = error instanceof AgentMuxError && (error.detail === 'not_applied' || error.controlFailure?.disposition === 'not_applied')
      return await operations.settle(input, actor, claim.receipt, { outcome: notApplied ? 'not-applied' : 'unknown', acknowledgement: null,
        issue: 'Original raw Terminal operation ' + input.operationId + ': ' + String(error) + '. Inspect this original operation; do not replay it.' })
    }
  }

  async resizeTerminal(ref: AgentMuxRunRef, cols: number, rows: number): Promise<AgentMuxRunAppliedSize> {
    this.requireConnected()
    const applied = await this.kernel.resize(ref.runId, cols, rows)
    return { runId: ref.runId, cols: applied.cols, rows: applied.rows }
  }

  async signalTerminal(ref: AgentMuxRunRef, signal: string): Promise<void> {
    this.requireConnected()
    if (signal !== 'SIGINT') {
      throw new AgentMuxError('CtxMux exposes only portable Interrupt.', 'SIGNAL_UNSUPPORTED')
    }
    await this.kernel.interrupt(ref.runId)
  }

  async stopTerminal(ref: AgentMuxRunRef): Promise<void> {
    await this.stopPreparedTerminal(await this.prepareTerminalStop(ref))
  }

  async prepareTerminalStop(ref: AgentMuxRunRef, operationId?: string): Promise<AgentMuxPreparedTerminalStop> {
    this.requireConnected()
    const operation = await this.kernel.prepareStop(ref.runId, operationId)
    return parsePreparedTerminalStop({ run: { ...ref }, ownerInstanceId: operation.daemonInstance, operationId: operation.operationKey })
  }

  async stopPreparedTerminal(value: AgentMuxPreparedTerminalStop): Promise<TerminalStopResult> {
    this.requireConnected()
    const prepared = parsePreparedTerminalStop(value), ref = prepared.run
    // Reserve the operation before recording intent. A failed preparation must
    // not leave a stale "user stopped" marker that misclassifies a later exit.
    const operation = { runId: ref.runId, daemonInstance: prepared.ownerInstanceId, operationKey: prepared.operationId }
    this.stopRequestedRuns.add(ref.runId)
    let acknowledged: Awaited<ReturnType<typeof this.kernel.stop>> | null = null
    try {
      acknowledged = await this.kernel.stop(operation)
    } catch (error) {
      if (error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found') {
        // The Run is already terminal; continue with the same receipt path.
      } else {
        // No lifecycle reservation exists for this low-level API. Do not let
        // a failed submission poison classification of a later exit.
        this.stopRequestedRuns.delete(ref.runId)
        throw error
      }
    }
    if (acknowledged && (acknowledged.run.runId !== ref.runId || acknowledged.run.state.type === 'running'))
      throw new AgentMuxError('The original Stop ACK does not confirm this Run quiescent.', 'CONTROL_PROTOCOL_ERROR')
    this.runPids.delete(ref.runId)
    this.publisher.publish({
      type: 'run-removed',
      run: { ...ref },
      evidence: { source: 'user', observedAt: Date.now(), run: { ...ref } }
    })
    if (!acknowledged) return { kind: 'absent', runId: ref.runId }
    const state = this.projectRun(acknowledged.run).state
    if (state === 'running') throw new AgentMuxError('The original Stop did not confirm quiescence.', 'CONTROL_PROTOCOL_ERROR')
    return { kind: 'acknowledged', runId: ref.runId, disposition: acknowledged.disposition, state }
  }

  /**
   * 一次 Discussion：受管 Agent A 创建专属 Agent B 并投递首条消息。
   *
   * author 由 Core 从 A 交回的凭证解析——调用方声称的身份不作数。首条消息作为 B 的启动
   * Prompt 投递，但那只是**账本首条消息的 transport**：Provider 收下启动参数最多证明
   * `delivered`，证明不了 B 接受或回复了它。
   *
   * 创建走的是 `createAgent` 那条已验证的 reservation → commit 原子路径，不复制一份；
   * 相同 operationId 因此天然落到同一个 Thread，重试不会再建一个 Session、
   * 也不会重复注入 Prompt。
   */
  /**
   * 解析调用方的 author，失败即关闭。
   *
   * 每个通信动作都先过这里：author 由 Core 从凭证解析，调用方声称的身份不作数。
   * 抽成一处，是为了让"新增一个动作"不必重新想一遍怎么验身份——漏验一次就是一个冒充口子。
   */
  private resolveMessageAuthor(
    capability: string, callerAgentSessionId: string,
    caller = this.registry.get(callerAgentSessionId)
  ): string {
    return resolveCapabilityAuthor(capability, {
      agentSessionId: caller.agentSessionId,
      workspacePath: caller.workspacePath,
      runId: caller.run.runId,
      capabilityHash: caller.capabilityHash ?? ''
    }, caller.run.runId)
  }

  /** Validate the caller capability and return the authoritative live Session/Run facts. */
  async authorizeAgentCaller(capability: string, callerAgentSessionId: string): Promise<AgentMuxAgentSession> {
    const caller = await this.currentStoredAgentSession(callerAgentSessionId)
    this.resolveMessageAuthor(capability, callerAgentSessionId, caller)
    return this.projectSession(caller)
  }

  /** Bind every persisted A2A identity fact to the authoritative live Session/Run before append. */
  async authorizeAgentMessage(input: {
    capability: string
    callerAgentSessionId: string
    senderAgentSessionId: string | null
    senderSessionId: string | null
    senderRunId: string | null
    recipientSessionId: string | null
    recipientRunId: string | null
  }): Promise<void> {
    await this.messageAuthorBinding(input)
  }

  private async messageAuthorBinding(input: Parameters<AgentMuxClient['authorizeAgentMessage']>[0]): Promise<Readonly<AgentCapabilityBinding>> {
    const sender = await this.currentStoredAgentSession(input.callerAgentSessionId)
    this.resolveMessageAuthor(input.capability, input.callerAgentSessionId, sender)
    if (input.senderAgentSessionId !== sender.agentSessionId || input.senderSessionId === null || input.senderRunId === null || input.senderSessionId !== sender.agentSessionId || input.senderRunId !== sender.run.runId) {
      throw new AgentMuxError('A2A sender facts do not match the authorized Agent Session/Run.', 'MESSAGE_SENDER_MISMATCH')
    }
    if (input.recipientSessionId === null || input.recipientRunId === null) {
      throw new AgentMuxError('A2A recipient Session/Run facts are required.', 'MESSAGE_RECIPIENT_MISMATCH')
    }
    const recipient = await this.currentStoredAgentSession(input.recipientSessionId)
    if (input.recipientRunId !== recipient.run.runId) {
      throw new AgentMuxError('A2A recipient facts do not match the resolved Agent Session/Run.', 'MESSAGE_RECIPIENT_MISMATCH')
    }
    return Object.freeze({ agentSessionId: sender.agentSessionId, workspacePath: sender.workspacePath,
      runId: sender.run.runId, capabilityHash: sender.capabilityHash ?? '' })
  }

  /** The same exact author fence is used for first dispatch and waiting-input rejoin. */
  private async messageInputAuthority(input: Parameters<AgentMuxClient['authorizeAgentMessage']>[0]): Promise<import('./prompt-submission.js').AgentPromptInputAuthority> {
    const binding = await this.messageAuthorBinding(input)
    return { binding, assertCurrent: async () => {
      await this.messageAuthorBinding(input)
      const sender = await this.currentStoredAgentSession(binding.agentSessionId)
      await this.registry.refresh(sender.agentSessionId, sender.run)
      const run = await this.requireCurrentAgentRun(sender)
      if (run.state.type !== 'running') throw new AgentMuxError('The original message author Run is not running.', 'AGENT_CAPABILITY_STALE_RUN')
    } }
  }

  /** Explicit consumption is durable and recipient-scoped, independent of input or human reading. */
  async checkDeliveries(input: {
    capability: string
    callerAgentSessionId: string
    limit: number
  }): Promise<AgentMuxDeliveryBatch> {
    const reader = await this.currentStoredAgentSession(input.callerAgentSessionId)
    const consumerId = this.resolveMessageAuthor(input.capability, input.callerAgentSessionId, reader)
    return await this.messageQueue.check({ consumerId, readerRun: reader.run, limit: input.limit },
      async () => { await this.assertCurrentMessageReader(input.capability, consumerId, reader.run) })
  }

  /** Ack advances only this exact reader's pinned batch; it does not mean accepted or replied. */
  async ackDeliveryBatch(input: {
    capability: string
    callerAgentSessionId: string
    readerRun: AgentMuxRunRef
    generation: number
  }): Promise<AgentMuxDeliveryAcknowledgement> {
    const reader = await this.currentStoredAgentSession(input.callerAgentSessionId)
    const consumerId = this.resolveMessageAuthor(input.capability, input.callerAgentSessionId, reader)
    if (!sameRun(reader.run, input.readerRun)) {
      throw new AgentMuxError('The delivery reader Run changed.', 'MESSAGE_ACK_GENERATION_STALE')
    }
    return await this.messageQueue.ack({ consumerId, readerRun: input.readerRun, generation: input.generation },
      async () => { await this.assertCurrentMessageReader(input.capability, consumerId, input.readerRun) })
  }

  private async currentStoredAgentSession(agentSessionId: string): Promise<AgentMuxStoredAgentSession> {
    // Do not mutate/reload the active registry or trust a connect-time capability cache. Session
    // persistence is read at the admission boundary; no Session write/Provider probe.
    const session = await this.store.readMetadata(agentSessionId)
    if (!session || session.hostId !== 'local') throw new AgentMuxError('Agent Session is unknown.', 'UNKNOWN_AGENT_SESSION')
    return session
  }

  private async assertCurrentMessageReader(capability: string, consumerId: string, expectedRun: AgentMuxRunRef): Promise<void> {
    const current = await this.currentStoredAgentSession(consumerId)
    this.resolveMessageAuthor(capability, consumerId, current)
    if (!sameRun(current.run, expectedRun)) {
      throw new AgentMuxError('The delivery reader Run changed before mutation.', 'MESSAGE_ACK_GENERATION_STALE')
    }
  }

  /** 回答一个问题。相同回答幂等，不同回答冲突。 */
  answerAsk(input: {
    capability: string
    callerAgentSessionId: string
    ask: AgentAsk
    answer: string
  }): AgentAsk {
    this.resolveMessageAuthor(input.capability, input.callerAgentSessionId)
    return answerAsk(input.ask, input.answer, Date.now())
  }

  /** 不等了。与超时同为 closed，但原因不同。 */
  cancelAsk(input: { capability: string; callerAgentSessionId: string; ask: AgentAsk }): AgentAsk {
    this.resolveMessageAuthor(input.capability, input.callerAgentSessionId)
    return cancelAsk(input.ask, Date.now())
  }

  /** Declare a communication handoff; external Task ownership is not changed by Core. */
  handOff(input: {
    capability: string
    callerAgentSessionId: string
    toAgentSessionId: string
    taskId: string
  }): HandoffResult {
    const from = this.resolveMessageAuthor(input.capability, input.callerAgentSessionId)
    return handOff({
      fromAgentSessionId: from,
      toAgentSessionId: input.toAgentSessionId,
      taskId: input.taskId,
      at: Date.now()
    })
  }

  /** Open supervision for an already recorded message; no input or external Task mutation. */
  async openDispatch(input: {
    capability: string
    callerAgentSessionId: string
    sourceMessageId: string
  }): Promise<Dispatch> {
    this.requireConnected()
    const caller = await this.currentStoredAgentSession(input.callerAgentSessionId)
    const author = this.resolveMessageAuthor(input.capability, input.callerAgentSessionId, caller)
    const dispatch = await this.messageQueue.openDispatch({ callerAgentSessionId: author, sourceMessageId: input.sourceMessageId },
      async (messages) => {
        const localRuntime = messages[0]?.senderRuntimeId && this.requireCreationAuthority().runtimeId
        if (localRuntime && messages[0]!.senderRuntimeId !== localRuntime) throw new AgentMuxError('Only the original Runtime source can open this Dispatch.', 'DISPATCH_PARTICIPANT_MISMATCH')
        await this.assertDispatchAdmission(input.capability, author, caller.run, messages)
      })
    this.publisher.publish({ type: 'dispatch-changed', sourceMessageId: dispatch.sourceMessageId,
      ownerAgentSessionId: dispatch.ownerAgentSessionId, workerAgentSessionId: dispatch.workerAgentSessionId,
      threadId: dispatch.threadId, evidence: { source: 'agentmux', observedAt: Date.now(), run: caller.run } })
    return dispatch
  }

  /** Each actual reply is one durable event; only an authorized worker_done settles waiting. */
  async recordDispatchEvent(input: {
    capability: string
    callerAgentSessionId: string
    sourceMessageId: string
    replyMessageId: string
    kind: DispatchEventKind
  }): Promise<Dispatch> {
    this.requireConnected()
    const caller = await this.currentStoredAgentSession(input.callerAgentSessionId)
    const author = this.resolveMessageAuthor(input.capability, input.callerAgentSessionId, caller)
    const dispatch = await this.messageQueue.recordDispatchEvent({ callerAgentSessionId: author,
      sourceMessageId: input.sourceMessageId, replyMessageId: input.replyMessageId, kind: input.kind },
    async (messages) => {
      const actorRuntime = input.kind === 'cleanup' ? messages[0]!.senderRuntimeId : messages[0]!.recipientRuntimeId
      if (actorRuntime && actorRuntime !== this.requireCreationAuthority().runtimeId) throw new AgentMuxError('This Dispatch action belongs to the other exact Runtime participant.', 'DISPATCH_PARTICIPANT_MISMATCH')
      await this.assertDispatchAdmission(input.capability, author, caller.run, messages, true)
    })
    this.publisher.publish({ type: 'dispatch-changed', sourceMessageId: dispatch.sourceMessageId,
      ownerAgentSessionId: dispatch.ownerAgentSessionId, workerAgentSessionId: dispatch.workerAgentSessionId,
      threadId: dispatch.threadId, event: dispatch.events.find(event => event.replyMessageId === input.replyMessageId)!,
      evidence: { source: 'agentmux', observedAt: Date.now(), run: caller.run } })
    return dispatch
  }

  async showDispatch(input: {
    capability: string
    callerAgentSessionId: string
    sourceMessageId: string
  }): Promise<Dispatch> {
    this.requireConnected()
    const caller = await this.currentStoredAgentSession(input.callerAgentSessionId)
    const author = this.resolveMessageAuthor(input.capability, input.callerAgentSessionId, caller)
    return await this.messageQueue.showDispatch({ callerAgentSessionId: author, sourceMessageId: input.sourceMessageId },
      async (messages) => { await this.assertDispatchAdmission(input.capability, author, caller.run, messages) })
  }

  /** Read original intake before any input claim or dispatch exists; no Runtime readiness is required. */
  async readMessage(input: AgentMuxMessageFieldRead & { caller?: { agentSessionId: string; capability: string } }): Promise<AgentMuxMessageFieldPage | null>
  async readMessage(input: AgentMuxMessageRead & { field?: undefined; caller?: { agentSessionId: string; capability: string } }): Promise<AgentMuxMessageReadView | null>
  async readMessage(input: AgentMuxMessageReadRequest & { caller?: { agentSessionId: string; capability: string } }): Promise<AgentMuxMessageReadView | AgentMuxMessageFieldPage | null>
  async readMessage(input: AgentMuxMessageReadRequest & { caller?: { agentSessionId: string; capability: string } }): Promise<AgentMuxMessageReadView | AgentMuxMessageFieldPage | null> {
    validateMessageFieldRead(input)
    const participant = parseMessageParticipantSelection(input)
    this.messageParticipantRuntime(participant, input.caller?.agentSessionId)
    if ((input.operationId !== undefined) === (input.messageId !== undefined)) throw new AgentMuxError(
      'Choose exactly one original message operationId or messageId.', 'INVALID_CONTROL_REQUEST')
    const reauthorize = async (message: DurableAgentMuxMessage | null) => {
      const caller = input.caller
      if (caller) await this.authorizeRetainedAgentCaller(caller.capability, caller.agentSessionId)
      const sessionId = participant?.participantSessionId ?? caller?.agentSessionId
      if (message && sessionId && !await this.localMessageParticipant(message.envelope, sessionId)) throw new AgentMuxError(
        'Only the selected original Runtime-qualified participant can read this message.', 'MESSAGE_PARTICIPANT_MISMATCH')
    }
    const message = await (input.messageId === undefined
      ? this.messageQueue.readByOperationId(input.operationId!, reauthorize, input.notificationId)
      : this.messageQueue.readByMessageId(input.messageId, reauthorize, input.notificationId))
    if (!message) return null
    if (input.field !== undefined) {
      const cut = await this.messageQueue.readConversationInputCut(message.envelope.recipientSessionId ?? '')
      return readMessageField(message, { ...input, field: input.field }, { queueId: cut.queueId, incarnation: cut.incarnation })
    }
    const key = originalMessageInputKey(message)
    // Optional membership observation cannot revoke the original authorized body read.
    const inputOrigin = key ? await this.messageQueue.readConversationInputOrigin(key).catch(() => null) : null
    return { ...this.withAutomaticNotification(message), inputOrigin }
  }

  private async localMessageParticipant(envelope: Pick<AgentMuxMessageEnvelope, 'senderSessionId' | 'recipientSessionId' | 'senderRuntimeId' | 'recipientRuntimeId'>, agentSessionId: string): Promise<boolean> {
    const runtimeId = envelope.senderRuntimeId || envelope.recipientRuntimeId ? this.requireCreationAuthority().runtimeId : undefined
    return messageHasParticipant(envelope, agentSessionId, runtimeId)
  }

  private messageParticipantRuntime(participant: { participantSessionId: string; participantRuntimeId: string } | undefined, callerSessionId?: string): string | null | undefined {
    if (participant && (participant.participantRuntimeId !== this.requireCreationAuthority().runtimeId ||
      callerSessionId !== undefined && participant.participantSessionId !== callerSessionId)) throw new AgentMuxError(
      'This reader can only narrow to its original local Runtime participant.', 'MESSAGE_PARTICIPANT_MISMATCH')
    return participant?.participantRuntimeId ?? (callerSessionId ? this.creationAuthority?.runtimeId ?? null : undefined)
  }

  /** A saved reference still waiting for an automatic path names it; an unknown recipient or Provider stays absent. */
  private withAutomaticNotification<T extends { envelope: { recipientSessionId: string | null }; deliveryMode?: 'reference' | 'outbox'; notification?: AgentMuxMessageNotificationStatus }>(message: T): T {
    const notification = message.notification, recipient = message.envelope.recipientSessionId
    if (message.deliveryMode !== 'reference' || notification?.state !== 'pending' || notification.notificationId !== undefined ||
        !recipient || !this.registry.has(recipient)) return message
    const provider = this.providers.list().find(candidate => candidate.id === this.registry.get(recipient).providerId)
    return provider ? { ...message, notification: { ...notification, automatic: automaticNotification(provider) } } : message
  }

  /** Original A2A metadata only; no connection, Run probe, input or acknowledgement. */
  async listMessages(input: import('./agent-message-query.js').AgentMuxMessageQuery & { caller?: { agentSessionId: string; capability: string } }): Promise<import('./agent-message-query.js').AgentMuxMessagePage> {
    return await this.withSessionRecordRead(input.participantSessionId, async () => {
      const caller = input.caller
      if (caller && caller.agentSessionId !== input.participantSessionId) throw new AgentMuxError(
        'An Agent can only browse its own original messages.', 'MESSAGE_PARTICIPANT_MISMATCH')
      this.messageReadUsed = true
      void this.observeMessageReads()?.refresh()
      const runtimeId = this.messageParticipantRuntime(input.participantRuntimeId === undefined ? undefined : parseMessageParticipantSelection(input), caller?.agentSessionId)
      const page = await this.messageQueue.listMessages(input, async () => {
        if (caller) await this.authorizeRetainedAgentCaller(caller.capability, caller.agentSessionId)
      }, runtimeId)
      return { ...page, messages: page.messages.map(message => this.withAutomaticNotification(message)) }
    })
  }

  /** Batch coordination freezes once; every target consumes the existing single-message Inbox owner. */
  async broadcastMessages(input: AgentMuxMessageBroadcastInput & { capability: string; callerAgentSessionId: string;
    sourceDevice?: import('./types.js').AgentOperationDevice }, context?: AgentInputCallContext): Promise<AgentMuxMessageBroadcastReceipt> {
    return runAgentMessageBroadcast(input, { queue: this.messageQueue,
      ...(input.sourceDevice === undefined ? {} : { sourceDevice: normalizeOperationDevice(input.sourceDevice) }),
      authorize: async () => {
        context?.requestSignal?.throwIfAborted()
        await context?.assertCurrent?.()
        const author = await this.authorizeRetainedAgentCaller(input.capability, input.callerAgentSessionId)
        return { hostId: author.hostId, agentSessionId: author.agentSessionId, runId: author.run.runId }
      },
      resolve: async agentSessionId => {
        const target = await this.currentStoredAgentSession(agentSessionId)
        return { hostId: target.hostId, agentSessionId: target.agentSessionId, runId: target.run.runId }
      },
      send: async (intent, target) => this.submitAgentMessage({ agentSessionId: target.agentSessionId,
        envelope: { schema: 'agentmux.a2a.v1', messageId: target.messageId, operationId: target.operationId, createdAt: intent.createdAt,
          sender: { kind: 'agent-session', agentSessionId: intent.author.agentSessionId }, recipient: { kind: 'agent-session', agentSessionId: target.agentSessionId },
          senderSessionId: intent.author.agentSessionId, senderRunId: intent.author.runId, recipientSessionId: target.agentSessionId, recipientRunId: target.runId,
          threadId: target.messageId, correlationId: target.messageId, replyTo: null, workspaceId: null, body: intent.body },
        execution: 'default', sourceChannel: intent.sourceChannel, ...(intent.sourceDevice ? { sourceDevice: intent.sourceDevice } : {}),
        caller: { agentSessionId: input.callerAgentSessionId, capability: input.capability } }, context)
    })
  }

  /** Read the original author's frozen batch and current original-message receipts, never resend. */
  async inspectMessageBroadcast(input: { operationId: string; caller?: { agentSessionId: string; capability: string } }): Promise<AgentMuxMessageBroadcastReceipt | null> {
    return this.messageQueue.inspectBroadcast(input.operationId, async authorSessionId => {
      if (!input.caller) return
      await this.authorizeRetainedAgentCaller(input.caller.capability, input.caller.agentSessionId)
      if (authorSessionId !== undefined && authorSessionId !== input.caller.agentSessionId) throw new AgentMuxError(
        'An Agent can only inspect its own original broadcast.', 'MESSAGE_PARTICIPANT_MISMATCH')
    })
  }

  /** Original journal events from either side; no Runtime connection or consumer mutation. */
  async listMessageEvents(input: import('./agent-message-events.js').AgentMuxMessageEventsQuery & { caller?: { agentSessionId: string; capability: string } }): Promise<import('./agent-message-events.js').AgentMuxMessageEventsPage> {
    return await this.withSessionRecordRead(input.participantSessionId, async () => {
      const { caller, ...query } = input
      if (caller && caller.agentSessionId !== input.participantSessionId) throw new AgentMuxError(
        'An Agent can only browse its own original events.', 'MESSAGE_PARTICIPANT_MISMATCH')
      this.messageReadUsed = true
      void this.observeMessageReads()?.refresh()
      const runtimeId = caller ? this.creationAuthority?.runtimeId ?? null : undefined
      return this.messageQueue.listMessageEvents(query, async () => {
        if (caller) await this.authorizeRetainedAgentCaller(caller.capability, caller.agentSessionId)
      }, runtimeId)
    })
  }

  /** SDK callers are trusted Host readers; managed authority is checked again under the journal lock. */
  async readDispatch(input: { sourceMessageId: string; caller?: { agentSessionId: string; capability: string } } & import('./agent-message-query.js').AgentMuxMessageParticipantSelection): Promise<DispatchObservation> {
    const caller = input.caller
    const participant = parseMessageParticipantSelection(input)
    this.messageParticipantRuntime(participant, caller?.agentSessionId)
    const sessionId = participant?.participantSessionId ?? caller?.agentSessionId
    return this.messageQueue.readDispatch({ sourceMessageId: input.sourceMessageId,
      ...(sessionId ? { callerAgentSessionId: sessionId } : {}) }, async messages => {
      if (caller) await this.authorizeRetainedAgentCaller(caller.capability, caller.agentSessionId)
      if (sessionId && !await this.localMessageParticipant(messages[0]!, sessionId)) throw new AgentMuxError('Only an original Runtime-qualified participant can read this Dispatch.', 'DISPATCH_PARTICIPANT_MISMATCH')
      return this.dispatchIdentityDiagnostics(messages)
    })
  }

  async listDispatches(input: { participantSessionId: string; participantRuntimeId?: string; afterSourceMessageId?: string; limit?: number;
    caller?: { agentSessionId: string; capability: string } }): Promise<DispatchPage> {
    return await this.withSessionRecordRead(input.participantSessionId, async () => {
      const caller = input.caller
      if (caller && caller.agentSessionId !== input.participantSessionId) throw new AgentMuxError(
        'An Agent can only list its own Dispatch participation.', 'DISPATCH_PARTICIPANT_MISMATCH')
      const runtimeId = this.messageParticipantRuntime(input.participantRuntimeId === undefined ? undefined : parseMessageParticipantSelection(input), caller?.agentSessionId)
      return this.messageQueue.listDispatches(input, async () => {
        if (caller) await this.authorizeRetainedAgentCaller(caller.capability, caller.agentSessionId)
      }, runtimeId)
    })
  }

  private async dispatchIdentityDiagnostics(messages: readonly AgentMuxMessageEnvelope[]): Promise<readonly DispatchIdentityDiagnostic[]> {
    const runtimeId = this.creationAuthority?.runtimeId
    if (runtimeId === undefined && messages.some(message => message.senderRuntimeId || message.recipientRuntimeId)) return messages.flatMap(message => [
      { agentSessionId: message.senderSessionId!, runId: message.senderRunId! }, { agentSessionId: message.recipientSessionId!, runId: message.recipientRunId! }
    ].filter(participant => participant.agentSessionId && participant.runId).map(participant => ({ ...participant, code: 'DISPATCH_IDENTITY_UNAVAILABLE' as const,
      message: 'The original local Runtime identity is unavailable. Recorded communication remains readable; restore that same Runtime owner before attributing a participant.' })))
    const participants = new Map<string, Set<string>>()
    for (const message of messages) for (const [id, runId, participantRuntimeId] of [
      [message.senderSessionId, message.senderRunId, message.senderRuntimeId], [message.recipientSessionId, message.recipientRunId, message.recipientRuntimeId]
    ]) {
      if (participantRuntimeId !== undefined && participantRuntimeId !== runtimeId) continue
      if (id && runId) { const runs = participants.get(id) ?? new Set<string>(); runs.add(runId); participants.set(id, runs) }
    }
    const observations = await Promise.all([...participants].map(async ([agentSessionId, runs]) => {
      try {
        const session = await this.store.readMetadata(agentSessionId)
        return [...runs].flatMap(runId => session?.hostId === 'local' && (session.run.runId === runId || session.retiredRuns.some(run => run.runId === runId))
          ? [] : [{ agentSessionId, runId, code: 'DISPATCH_IDENTITY_UNAVAILABLE' as const,
            message: 'This recorded participant Run is not confirmed by the current retained Session history. Keep the original communication and inspect its identity.' }])
      } catch (error) {
        return [...runs].map(runId => ({ agentSessionId, runId, code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' as const,
          message: `Current participant identity could not be read: ${error instanceof Error ? error.message : String(error)}. Recorded communication remains available.` }))
      }
    }))
    return observations.flat()
  }

  private async assertDispatchAdmission(
    capability: string, author: string, expectedRun: AgentMuxRunRef,
    messages: readonly AgentMuxMessageEnvelope[], semanticActor = false
  ): Promise<void> {
    const runtimeId = messages.some(message => message.senderRuntimeId || message.recipientRuntimeId) ? this.requireCreationAuthority().runtimeId : undefined
    if (runtimeId && messages.some(message => !((message.senderSessionId === author && message.senderRuntimeId === runtimeId) || (message.recipientSessionId === author && message.recipientRuntimeId === runtimeId)))) throw new AgentMuxError('The current caller is not this original Runtime-qualified participant.', 'DISPATCH_PARTICIPANT_MISMATCH')
    // Admission runs inside the existing journal lock. The SessionStore is a separate authority,
    // not an atomic transaction with this journal; no Provider probe or Session write is added.
    const participantIds = new Set([author, ...messages.flatMap(message => [
      ...(!message.senderRuntimeId || message.senderRuntimeId === runtimeId ? [message.senderSessionId] : []),
      ...(!message.recipientRuntimeId || message.recipientRuntimeId === runtimeId ? [message.recipientSessionId] : [])])])
    const sessions = new Map(await Promise.all([...participantIds].map(async id =>
      [id, id === null ? null : await this.store.readMetadata(id)] as const)))
    const current = sessions.get(author)
    if (!current || current.hostId !== 'local') throw new AgentMuxError('Dispatch caller Session is unknown.', 'UNKNOWN_AGENT_SESSION')
    this.resolveMessageAuthor(capability, author, current)
    if (!sameRun(current.run, expectedRun)) {
      throw new AgentMuxError('The Dispatch caller Run changed before admission.', 'AGENT_CAPABILITY_STALE_RUN')
    }
    for (const message of messages) {
      for (const [agentSessionId, runId, participantRuntimeId] of [
        [message.senderSessionId, message.senderRunId, message.senderRuntimeId], [message.recipientSessionId, message.recipientRunId, message.recipientRuntimeId]
      ]) {
        if (participantRuntimeId !== undefined && participantRuntimeId !== runtimeId) continue
        const participant = sessions.get(agentSessionId ?? null)
        // Reading or binding an existing source only needs its retained identity.
        // A newly authored Dispatch fact also needs this writer's semantic chain.
        if (!participant || participant.hostId !== 'local' || (semanticActor && agentSessionId === author
          ? !sessionSemanticResumeSourceRuns(participant).includes(runId!)
          : participant.run.runId !== runId && !participant.retiredRuns.some((run) => run.runId === runId))) {
          throw new AgentMuxError('A Dispatch message Run is outside the retained Session identity history.', 'DISPATCH_IDENTITY_UNAVAILABLE')
        }
      }
    }
  }

  async startDiscussion(input: {
    capability: string
    /**
     * 调用方自称的 Agent Session。它只是**上下文提示**：Core 会用凭证核对它，
     * 对不上就拒绝——所以改这个字段冒充别人是行不通的。
     */
    callerAgentSessionId: string
    executorId: AgentExecutorId
    providerId: AgentProviderId
    workspacePath: string
    body: string
    operationId: string
  }): Promise<{ thread: AgentThread; session: AgentMuxAgentSession }> {
    this.requireConnected()
    const author = await this.currentStoredAgentSession(input.callerAgentSessionId)
    const plan = planDiscussion({
      capability: input.capability,
      binding: {
        agentSessionId: author.agentSessionId,
        workspacePath: author.workspacePath,
        runId: author.run.runId,
        capabilityHash: author.capabilityHash ?? ''
      },
      currentRunId: author.run.runId,
      targetWorkspacePath: input.workspacePath,
      body: input.body,
      operationId: input.operationId,
      now: Date.now()
    })
    const { session, promptConfirmed } = await this.createAgentWithDelivery({
      executorId: input.executorId,
      providerId: input.providerId,
      workspacePath: input.workspacePath,
      prompt: plan.launchPrompt,
      initialMessage: { callerAgentSessionId: author.agentSessionId, capability: input.capability, threadId: plan.threadId },
      injectAgentMuxGuide: true,
      // 同一个 operation id：重试落到同一次创建，不会重复 Spawn 或重复注入 Prompt。
      createOperationId: input.operationId
    })
    return {
      thread: {
        ...plan.thread,
        targetAgentSessionId: session.agentSessionId,
        // ctxmux 收下了启动输入——这最多证明送达。
        delivery: promptConfirmed ? advanceDelivery(plan.thread.delivery, 'delivered', Date.now()) : plan.thread.delivery
      },
      session
    }
  }

  async createAgent(input: AgentMuxAgentCreateInput): Promise<AgentMuxAgentSession> {
    return (await this.createAgentWithDelivery(input)).session
  }

  async createAgentWithDelivery(input: AgentMuxAgentCreateInput): Promise<{
    session: AgentMuxAgentSession; promptConfirmed: boolean;
    creation: NonNullable<AgentMuxAgentSession['creation']>
  }> {
    if ('takeover' in input) throw new AgentMuxError('Takeover provenance is read only from its original spatial admission.', 'INVALID_CONTROL_REQUEST')
    if ('initialMessageAdmission' in input || 'verifiedAuthor' in input || 'initialMessageOrigin' in input || 'createdBy' in input) {
      throw new AgentMuxError('Cross-Host initial messages require the target-owned creation contract.', 'MESSAGE_ENVELOPE_REQUIRED')
    }
    return await this.createAgentWithDeliveryAuthorized(input)
  }

  private async createAgentWithDeliveryAuthorized(input: AgentMuxAgentCreateInput): ReturnType<AgentMuxClient['createAgentWithDelivery']> {
    this.requireConnected()
    return await this.runAgentCreation('direct', input, async (frozen, execution) =>
      await this.createAgentWithDeliveryAttempt(frozen as AgentMuxAgentCreateInput, undefined, execution))
  }

  /** The original local caller and Run fence shared by direct and target-owned local creation. */
  private async readCreationCallers(input: Pick<AgentMuxAgentCreateInput, 'creationCaller' | 'initialMessage' | 'prompt'>, execution: AgentCreationExecution) {
    const { preparation } = execution
    let author: AgentMuxStoredAgentSession | undefined
    if (input.initialMessage) {
      if (!input.prompt?.trim()) throw new AgentMuxError('An initial Agent message needs a body.', 'INVALID_AGENT_PROMPT')
      author = await preparation(() => this.currentStoredAgentSession(input.initialMessage!.callerAgentSessionId))
      this.resolveMessageAuthor(input.initialMessage.capability, input.initialMessage.callerAgentSessionId, author)
    }
    let creator = author
    if (input.creationCaller) {
      creator = await preparation(() => this.currentStoredAgentSession(input.creationCaller!.agentSessionId))
      this.resolveMessageAuthor(input.creationCaller.capability, input.creationCaller.agentSessionId, creator)
    }
    if (execution.sources && (!isDeepStrictEqual(execution.sources.author?.run, author?.run) ||
      !isDeepStrictEqual(execution.sources.creator?.run, creator?.run))) throw new AgentMuxError(
      'The original creation caller Run changed; the original request was retained.', 'AGENT_CREATION_SOURCE_CHANGED')
    execution.sources ??= structuredClone({ author, creator })
    return { initialAuthor: author, creator }
  }

  /** Release only this original live creation's currently installed resource backoff. */
  async continueAgentCreation(input: AgentMuxCreationContinueInput): Promise<AgentMuxCreationContinueReceipt> {
    const request = parseCreationContinueInput(input)
    const entry = this.activeCreations.get(request.createOperationId)
    if (!entry || entry.controller.signal.aborted) return { createOperationId: request.createOperationId, status: 'unknown' }
    if (request.agentSessionId !== undefined && entry.agentSessionId === undefined)
      return { createOperationId: request.createOperationId, status: 'unknown' }
    if (request.agentSessionId !== undefined && request.agentSessionId !== entry.agentSessionId) throw new AgentMuxError(
      'The original creation belongs to another Session. Its current request and wait are retained.', 'AGENT_CREATION_OPERATION_CONFLICT')
    return { createOperationId: request.createOperationId, ...(entry.agentSessionId ? { agentSessionId: entry.agentSessionId } : {}),
      status: entry.wake?.() ? 'woken' : 'not-waiting' }
  }

  private async runAgentCreation(kind: ActiveAgentCreation['kind'], input: ActiveAgentCreation['input'],
    execute: (input: ActiveAgentCreation['input'], execution: AgentCreationExecution) => ReturnType<AgentMuxClient['createAgentWithDelivery']>,
    retainAdmission?: () => Promise<() => void>
  ): ReturnType<AgentMuxClient['createAgentWithDelivery']> {
    const frozen = structuredClone(input)
    if (frozen.toolExecution !== undefined) frozen.toolExecution = parseAgentToolExecutionBinding(frozen.toolExecution)
    if (frozen.takeover !== undefined) frozen.takeover = parseAgentTakeoverProvenance(frozen.takeover)
    if (frozen.spatialIntent !== undefined) frozen.spatialIntent = parseAgentCreationSpatialIntent(frozen.spatialIntent)
    frozen.createOperationId ??= mintObjectId()
    const cid = frozen.createOperationId
    const conflict = () => new AgentMuxError(
      'This active creation belongs to another original request. Keep its identity and inspect the original operation.', 'AGENT_FORK_OPERATION_CONFLICT')
    const active = this.activeCreations.get(cid)
    if (active) {
      if (active.kind !== kind || !isDeepStrictEqual(active.input, frozen)) throw conflict()
      return await active.pending
    }
    const controller = new AbortController()
    const entry: ActiveAgentCreation = { kind, input: frozen, controller, pending: undefined! }
    const bind = (sid: string) => {
      const occupied = this.activeCreationSessions.get(sid)
      if (occupied && occupied !== entry) throw conflict()
      entry.agentSessionId = sid
      this.activeCreationSessions.set(sid, entry)
    }
    if (frozen.agentSessionId) bind(safeId(frozen.agentSessionId, 'Agent Session id'))
    let waiting = false
    // Defer execution so CID/controller/Promise are installed before any Store or authority read.
    const pending = Promise.resolve().then(async () => {
      const release = retainAdmission ? await retainAdmission() : undefined
      let execution: AgentCreationExecution | undefined
      try { return await retryAgentCreationResources({
        operationId: () => entry.agentSessionId ? agentLifecycleOperationIdentity('create', entry.agentSessionId, cid) : undefined,
        signal: controller.signal,
        setWake: wake => { if (wake) entry.wake = wake; else delete entry.wake },
        attempt: async ({ preparation, waitRevision }) => {
          await this.assertCreationNotCancelled(cid)
          if (!entry.agentSessionId) bind(await preparation(() => this.resolveAgentCreationSessionId(cid)))
          execution ??= { preparation, waitRevision, signal: controller.signal }
          return await execute({ ...frozen, agentSessionId: entry.agentSessionId! }, execution)
        },
        waiting: (error, retryAfterMs) => { waiting = true; this.publisher.publish({ type: 'agent-error',
          ...(entry.agentSessionId ? { agentSessionId: entry.agentSessionId } : {}), code: 'AGENT_CREATION_WAITING_FOR_STORAGE',
          message: `Storage is unavailable while checking and preparing the original creation. Its request and input are retained; retrying in ${retryAfterMs / 1_000}s. ${error instanceof Error ? error.message : String(error)}`,
          failure: deliveryFailure(error), evidence: { source: 'agentmux', observedAt: Date.now() } }) }
      }) } finally { release?.() }
    })
    entry.pending = pending
    this.activeCreations.set(cid, entry)
    try { return await pending }
    catch (error) {
      if (waiting) this.publisher.publish({ type: 'agent-error', ...(entry.agentSessionId ? { agentSessionId: entry.agentSessionId } : {}),
        code: 'AGENT_CREATION_RESOURCE_RETRY_STOPPED',
        message: `Automatic creation retry ended. ${error instanceof Error ? error.message : String(error)}`,
        failure: deliveryFailure(error), evidence: { source: 'agentmux', observedAt: Date.now() } })
      throw error
    } finally {
      if (this.activeCreations.get(cid) === entry) this.activeCreations.delete(cid)
      if (entry.agentSessionId && this.activeCreationSessions.get(entry.agentSessionId) === entry) this.activeCreationSessions.delete(entry.agentSessionId)
    }
  }

  private async createAgentWithDeliveryAttempt(input: AgentMuxAgentCreateInput & TakeoverCreationContribution,
    admitted: AgentCreationAdmission | undefined, execution: AgentCreationExecution): Promise<{
    session: AgentMuxAgentSession; promptConfirmed: boolean; creation: NonNullable<AgentMuxAgentSession['creation']>
  }> {
    this.requireConnected()
    const { signal } = execution
    const { preparation } = execution
    const forkSource = input.forkSource === undefined ? undefined : parseAgentForkSource(input.forkSource)
    const nativeResumeSource = input.nativeResumeSource === undefined ? undefined : parseAgentNativeResumeSource(input.nativeResumeSource)
    if (nativeResumeSource && (forkSource || nativeResumeSource.nativeHandle.providerId !== input.providerId || nativeResumeSource.workspacePath !== input.workspacePath)) {
      throw new AgentMuxError('Native resume must keep its exact Provider and execution directory, without a fork source.', 'INVALID_AGENT_NATIVE_RESUME_SOURCE')
    }
    if ('authorAgentSessionId' in input) throw new AgentMuxError('Agent authors must use an authenticated initial message.', 'MESSAGE_ENVELOPE_REQUIRED')
    if (input.agentMuxTask !== undefined && typeof input.agentMuxTask !== 'string') throw new AgentMuxError('A platform task must be explicit text from its producer.', 'INVALID_AGENT_PROMPT')
    const createOperationId = input.createOperationId ?? mintObjectId()
    const agentSessionId = safeId(input.agentSessionId ?? await this.resolveAgentCreationSessionId(createOperationId), 'Agent Session id')
    const executorId = safeId(input.executorId, 'Agent Executor id')
    const readCallers = () => this.readCreationCallers(input, execution)
    const { initialAuthor, creator } = await readCallers()
    const createdBy: AgentMuxSpawnCreator | undefined = creator
      ? { agentSessionId: creator.agentSessionId, run: { ...creator.run }, owner: { kind: 'local' } }
      : admitted?.origin ? { agentSessionId: admitted.origin.source.agentSessionId,
        run: { runId: admitted.origin.source.runId }, owner: { kind: 'runtime', runtimeId: admitted.origin.source.runtimeId } } : undefined
    const intentDigest = admitted?.intentDigest ?? creationIntentDigest(input, agentSessionId, executorId, createOperationId, initialAuthor, creator)
    const executorInvocation = admitted?.executorRevision ? undefined : captureExecutorInvocation(input.providerId, executorId, createOperationId, intentDigest, input)
    const contextRequested = !(nativeResumeSource && !input.prompt?.trim() && !input.agentMuxTask?.trim()) &&
      Boolean(createdBy || forkSource || input.injectAgentMuxGuide || input.agentMuxNote?.trim() || input.sourceAgentMuxNote?.trim() || input.agentMuxTask?.trim() || input.optionalContext?.length)
    const lifecycleOperationId = agentLifecycleOperationIdentity('create', agentSessionId, createOperationId)
    // A replay reads the original created identity and receipt before checking a now-changed parent.
    const existing = await preparation(() => this.readCreationSession(agentSessionId, createOperationId))
    if (existing?.kind === 'retired-agent') throw new AgentMuxError(
      'The original creation belongs to a retired Agent. Inspect that operation; only an explicit reopen or a new creation intent can continue work.',
      'AGENT_CREATION_RETIRED', undefined, { disposition: 'not_applied', confirmedInputBytes: null })
    if (existing && existing.creation?.persistence !== 'unconfirmed') {
      if (existing.creation?.createOperationId !== createOperationId || existing.providerId !== input.providerId ||
        existing.executorId !== executorId || existing.workspacePath !== input.workspacePath ||
        JSON.stringify(existing.forkedFrom) !== JSON.stringify(forkSource) || existing.creation.intentDigest !== intentDigest) {
        throw new AgentMuxError('This creation operation is bound to another source or created Session.', 'AGENT_FORK_OPERATION_CONFLICT')
      }
      return { session: structuredClone(existing), promptConfirmed: creationPromptConfirmed(existing.creation, contextRequested), creation: existing.creation }
    }
    const pending = await preparation(() => this.registry.claimCreate(agentSessionId, lifecycleOperationId, intentDigest))
    if (pending) {
      const session = await this.completePreparedCreate(pending, await this.inspectPreparedCreation(pending))
      return { session: this.projectSession(session), creation: session.creation!, promptConfirmed: creationPromptConfirmed(session.creation!, contextRequested) }
    }
    if (input.terminalOnly && this.providers.get(input.providerId).managedAcp?.selects(input.launchOptions)) {
      throw new AgentMuxError('The selected Executor is configured for Terminal. Choose Terminal or a different Executor.', 'AGENT_EXECUTOR_INTERACTION_UNSUPPORTED')
    }
    // A new SID cannot stand in for the original namespace cut, even for an empty create.
    if (input.inputRuntimeId !== undefined && input.inputRuntimeId !== (await this.agentCreationAuthority()).runtimeId) throw new AgentMuxError('The original input belongs to another semantic Runtime.', 'RUNTIME_OWNER_MISMATCH')
    assertAgentInputEpoch(optionalInputEpoch(await this.store.readInputEpoch()), input)
    await preparation(() => this.assertExecutionDirectoryCreationAllowed(input.workspacePath))
    if (forkSource) {
      // A new fork needs only its exact source adopted. Original receipts and prepared
      // operations above remain readable even after that source later changes.
      await preparation(() => this.resolveRawAgentSession(forkSource.agentSessionId))
      assertAgentForkSource(forkSource, await preparation(() => this.currentStoredAgentSession(forkSource.agentSessionId)), input)
    }
    if (nativeResumeSource) {
      const managed = await preparation(() => this.managedNativeSessions(nativeResumeSource))
      if (managed.length) throw new AgentMuxError('This native conversation already has Core ownership. Continue its original Session; no Run was started.',
        managed.length > 1 ? 'AGENT_NATIVE_SESSION_AMBIGUOUS' : 'AGENT_NATIVE_SESSION_ALREADY_MANAGED', JSON.stringify({ managed }))
    }
    let initialEnvelope: AgentMuxMessageEnvelope | undefined
    if (input.initialMessage || admitted?.origin && input.prompt?.trim()) {
      if (!input.prompt?.trim()) throw new AgentMuxError('An initial Agent message needs a body.', 'INVALID_AGENT_PROMPT')
      const author = initialAuthor ? { agentSessionId: initialAuthor.agentSessionId, runId: initialAuthor.run.runId } : admitted!.origin!.source
      const threadId = input.initialMessage?.threadId ?? admitted?.threadId
      const messageId = threadId ? `${threadId}:0`
        : `initial-${createHash('sha256').update(createOperationId).digest('base64url').slice(0, 22)}`
      execution.initialEnvelope ??= {
        messageId, operationId: createOperationId, createdAt: Date.now(),
        sender: { kind: 'agent-session', agentSessionId: author.agentSessionId },
        recipient: { kind: 'agent-session', agentSessionId },
        senderSessionId: author.agentSessionId, senderRunId: author.runId,
        recipientSessionId: agentSessionId, recipientRunId: null,
        threadId: threadId ?? messageId, correlationId: messageId,
        replyTo: null, workspaceId: null, body: input.prompt
      }
      const queued = await preparation(() => this.messageQueue.append(execution.initialEnvelope!))
      initialEnvelope = queued.envelope
      // A creation retry reads the original receipt. It never resubmits an uncertain launch prompt.
      const existing = this.registry.list().find(session => session.agentSessionId === agentSessionId)
      if (existing) {
        if (existing.creation?.createOperationId !== createOperationId || existing.providerId !== input.providerId ||
          existing.executorId !== executorId || existing.workspacePath !== input.workspacePath) {
          throw new AgentMuxError('Initial message creation names another Session intent.', 'MESSAGE_ID_CONFLICT')
        }
        const promptConfirmed = existing.creation.initialPrompt === 'confirmed'
        await this.recordInitialMessageDelivery(existing, initialEnvelope, promptConfirmed, false)
        return { session: this.projectSession(existing), promptConfirmed, creation: existing.creation }
      }
    }
    await preparation(() => this.validateOwnedAgentCreation(input, agentSessionId))
    const originalPrompt = initialEnvelope ? renderAgentMuxMessageEnvelope(initialEnvelope) : input.prompt
    await preparation(() => this.prepareExecutionEnvironment())
    if (signal?.aborted) throw signal.reason
    let reservation: Awaited<ReturnType<AgentMuxAgentSessionRegistry['reserveNew']>> | undefined
    let hookBinding: AgentHookBinding | null = null
    let persisted: AgentMuxStoredAgentSession | null = null
    let preservePreparedCreation = false
    let startAttempted = false
    let creationError: unknown
    try {
      reservation = await preparation(async () => reservation = await this.registry.reserveNew(agentSessionId, lifecycleOperationId))
      const provider = this.providers.get(input.providerId)
      if (nativeResumeSource && !provider.assertNativeResumeSource) {
        throw new AgentMuxError(`${provider.label} does not support exact persisted conversation discovery.`, 'AGENT_NATIVE_SESSION_DISCOVERY_UNSUPPORTED')
      }
      const assertNativeSource = nativeResumeSource ? async () => await provider.assertNativeResumeSource!({ source: nativeResumeSource,
        workspacePath: input.workspacePath, env: input.env ?? {}, signal: new AbortController().signal }) : undefined
      if (assertNativeSource) await preparation(assertNativeSource)
      // 这个 Run 的说话凭证。raw 只进受管进程的环境，Core 侧只留 hash。
      const invocationCapability = issueAgentCapability()
      // `post-launch-only` 的 Provider 在启动期收不到任何 prompt（它的交互 UI 没有那个入口，
      // 见对应 Provider 模块的出处），所以**不给它组装启动 prompt**——交了只会被 buildLaunch
      // 拒绝，而运行时引导默认开、`composeAgentLaunchPrompt` 因此几乎总是非空，那等于这个
      // Provider 根本起不来。分流由 splitLaunchPromptByDelivery 唯一决定，两条生命周期路径共用；
      // 它同时交出 deferred 的那一半，下面必须真的送出去（见 deliverPostLaunchPrompt）。
      const composed = nativeResumeSource && !originalPrompt?.trim() && !input.agentMuxTask?.trim() ? { text: '', systemContext: undefined } : composeAgentLaunchPrompt(originalPrompt, forkSource ? true : input.injectAgentMuxGuide,
        [forkSource ? agentForkIdentityReminder(agentSessionId, forkSource) : undefined,
          createdBy ? agentSpawnContext(createdBy) : undefined, input.sourceAgentMuxNote, input.agentMuxNote].filter(Boolean).join('\n\n') || undefined, input.optionalContext, input.agentMuxTask,
        provider.catalog.capabilities.followUpPrompts === 'assistant-reply')
      const { atLaunch: launchPrompt, deferred: deferredPrompt } = splitLaunchPromptByDelivery(
        provider.catalog, composed.text
      )
      // Sealed launch options resolve to their argv core-side (fails closed on an un-declared choice) and
      // join the caller's args ahead of the prompt, exactly as buildArgs orders every other flag.
      const launchOptionArgv = provider.resolveLaunchArgv(input.launchOptions ?? {})
      if (forkSource && (!provider.catalog.capabilities.providerFork?.current || !provider.buildForkLaunch)) {
        throw new AgentMuxError(`${provider.label} does not support native current-conversation fork.`, 'AGENT_FORK_UNSUPPORTED')
      }
      let assertForkCurrent: (() => Promise<void>) | undefined
      if (forkSource) {
        const source = await preparation(() => this.currentStoredAgentSession(forkSource.agentSessionId))
        assertAgentForkSource(forkSource, source, input)
        const sourceRun = await this.requireCurrentAgentRun(source)
        if (sourceRun.state.type === 'running') {
          const witness = sourceRun.pid && provider.discoverNativeSession
            ? await provider.discoverNativeSession({ processId: sourceRun.pid, nativeHandle: source.nativeHandle, command: this.providerLaunch(source, sourceRun).command,
              args: this.providerLaunch(source, sourceRun).args, env: {}, workspacePath: source.workspacePath, signal: new AbortController().signal }) : null
          if (!witness?.handle || !sameNativeHandle(witness.handle, forkSource.expectedNativeHandle)) {
            throw new AgentMuxError('The fork source has no confirmed current native witness. Refresh or confirm it; its raw input is retained.', 'AGENT_FORK_SOURCE_CHANGED')
          }
          assertForkCurrent = async () => { await witness.assertCurrent() }
          await preparation(assertForkCurrent)
        }
      }
      const launchContext = {
        workspacePath: input.workspacePath,
        prompt: launchPrompt,
        args: [...(input.args ?? []), ...launchOptionArgv],
        env: input.env ?? {},
        ...(input.commandOverride === undefined ? {} : { commandOverride: input.commandOverride })
      }
      let plan = captureLaunchPath(forkSource ? provider.buildForkLaunch!({ ...launchContext, nativeHandle: forkSource.expectedNativeHandle })
        : nativeResumeSource ? provider.buildResumeLaunch({ ...launchContext, nativeHandle: nativeResumeSource.nativeHandle })
        : provider.buildLaunch(launchContext))
      const executableContext = { workspacePath: input.workspacePath, env: terminalEnvironment(plan.env) }
      const capability = await this.probePreparedAgent(input.providerId, plan.command, executableContext)
      if (!capability.installed && !(capability.providerId === provider.id && unconfirmedExecutableObservation(capability, plan.command))) {
        throw executorUnavailableError(provider.label, capability)
      }
      const originalExecutable = plan.command
      if (input.toolExecution && provider.managedAcp?.selects(input.launchOptions)) throw new AgentMuxError(
        'This original structured ACP launch has no split tool execution channel.', 'AGENT_ACP_TOOL_EXECUTION_UNAVAILABLE')
      const managedLaunch = input.toolExecution
        ? { plan: await this.prepareToolExecutionLaunch(provider, plan, input.toolExecution, input.workspacePath, agentSessionId, { lifecycleOperationId, capability: invocationCapability }) }
        : await provider.prepareManagedLaunch?.(plan, lifecycleOperationId, { kind: forkSource ? 'fork' : nativeResumeSource ? 'resume' : 'create', workspacePath: input.workspacePath, invocationArgs: launchContext.args, prompt: launchPrompt, ...(input.launchOptions ? { launchOptions: input.launchOptions } : {}) })
      if (managedLaunch) plan = managedLaunch.plan
      const initialInput: AgentMuxContinuityLaunchInput | undefined = composed.text.trim() ? {
        ...optionalInputEpoch(input.inputEpoch),
        input: { submissionId: `launch-prompt:${lifecycleOperationId}`, prompt: originalPrompt ?? '' },
        prompt: composed.text, digest: createHash('sha256').update(composed.text).digest('base64url'),
        message: { ...(composed.systemContext ? { systemContext: composed.systemContext } : {}),
          ...(originalPrompt?.trim() ? { userContent: originalPrompt } : {}),
          ...(initialEnvelope?.senderSessionId ? { authorAgentSessionId: initialEnvelope.senderSessionId } : {}) },
        delivery: managedLaunch?.promptDelivery === 'post-launch' || deferredPrompt.trim() ? 'post-launch' : 'launch',
        lifecycleOperationId, launchPlan: { program: plan.command, argsDigest: createHash('sha256').update(JSON.stringify(plan.args)).digest('base64url') }, state: 'prepared'
      } : undefined
      // Bind the original operation before preparing its carrier. Shared declarations contain no
      // binding credentials; the native process inherits this binding only through its Run env.
      await preparation(() => this.validateOwnedAgentCreation(input, agentSessionId))
      await this.requireHookIngressOwner()
      hookBinding = this.hookServer.createBinding(
        agentSessionId,
        input.providerId,
        hookBindingIdentity(lifecycleOperationId)
      )
      const launchHooksReady = managedLaunch?.managedHooks === false ? false : await this.ensureManagedHooks(
        provider,
        input.workspacePath,
        agentSessionId,
        input.env ?? {},
        hookBinding.endpoint,
        plan.hookLaunchIssue
      )
      const workspaceTrust = await this.prepareOwnedWorkspaceTrust(provider, input.workspacePath, agentSessionId, input.env ?? {}, lifecycleOperationId, input.toolExecution)
      const launchOptions = normalizeLaunchOptionSelection(input.launchOptions)
      let preparedCreation: AgentMuxPreparedCreation | undefined
      if (reservation.kind === 'create') {
        const preparedAt = Date.now()
        preparedCreation = { kind: 'agent', ...(input.toolExecution ? { toolExecution: input.toolExecution } : {}), agentSessionId, providerId: input.providerId, executorId, hostId: 'local',
          workspacePath: input.workspacePath, hookBindingId: hookBinding.bindingId, hookToken: hookBinding.endpoint.token,
          ...(managedLaunch?.nativeActor ? { nativeActor: managedLaunch.nativeActor } : {}),
          ...(initialInput ? { initialInput } : {}),
          ...(executorInvocation ? { executorInvocation: executorInvocation.value } : {}),
          capabilityHash: hashAgentCapability(invocationCapability), createdAt: preparedAt, updatedAt: preparedAt,
          creation: { createOperationId, ...optionalInputEpoch(input.inputEpoch), ...(input.inputRuntimeId === undefined ? {} : { inputRuntimeId: input.inputRuntimeId }), intentDigest, ...(executorInvocation ? { executorInvocationDigest: executorInvocation.digest } : {}), ...(workspaceTrust ? { workspaceTrust } : {}), ...(input.spatialIntent ? { spatialIntent: input.spatialIntent } : {}), ...(input.takeover ? { takeover: input.takeover } : {}), ...(createdBy ? { createdBy } : {}),
            ...(initialEnvelope ? { initialMessageId: initialEnvelope.messageId } : {}),
            initialPrompt: input.prompt?.trim() ? 'unknown' : 'not-requested', ...(contextRequested ? { agentMuxContext: 'unknown' as const } : {}), ...(admitted?.origin ? { initialMessageOrigin: admitted.origin } : {}), ...(admitted?.executorRevision ? { executorRevision: admitted.executorRevision } : {}) },
          ...(forkSource ? { forkedFrom: structuredClone(forkSource) } : {}),
          ...(nativeResumeSource ? { nativeHandle: structuredClone(nativeResumeSource.nativeHandle) } : {}), ...(launchOptions ? { launchOptions } : {}) }
      }
      const startInput = {
        operationKey: lifecycleOperationId,
        program: plan.command,
        args: plan.args,
        cwd: input.workspacePath,
        env: this.agentEnvironment(
          plan.env,
          agentSessionId,
          input.providerId,
          executorId,
          hookBinding,
          lifecycleOperationId,
          invocationCapability,
          launchHooksReady
        ),
        ...(input.cols === undefined ? {} : { cols: input.cols }),
        ...(input.rows === undefined ? {} : { rows: input.rows })
      }
      const preparedRequest = this.kernel.prepareStart(startInput)
      const preparedDispatch = { prepared: { createOperationId: lifecycleOperationId, workspacePath: input.workspacePath,
        launch: JSON.stringify({ createOperationId: lifecycleOperationId, request: preparedRequest }) }, runtime: this.kernel.creationRuntimeIdentity() }
      // The adapter may wrap the CLI. Freeze the actual argv/environment and its input carrier together.
      if (initialInput) initialInput.launchPlan = { program: preparedRequest.program,
        argsDigest: createHash('sha256').update(JSON.stringify(preparedRequest.args)).digest('base64url') }
      if (reservation.kind === 'create') {
        reservation = await this.registry.prepareCreate(reservation, preparedCreation!, preparedDispatch)
        if (!isDeepStrictEqual(reservation.preparedDispatch, preparedDispatch)) throw new AgentMuxError(
          'The original Store did not confirm the complete frozen Start and Runtime. No Run was started.', 'AGENT_CREATION_PREPARATION_UNCONFIRMED')
        this.pendingLifecycleBindings.set(lifecycleOperationId, hookBinding)
      }
      // If any final read had to wait, earlier authority reads must be fresh too.
      let checkedRevision: number
      do {
        checkedRevision = execution.waitRevision()
        if (forkSource) {
          assertAgentForkSource(forkSource, await preparation(() => this.currentStoredAgentSession(forkSource.agentSessionId)), input)
          if (assertForkCurrent) await preparation(assertForkCurrent)
        }
        if (assertNativeSource) await preparation(assertNativeSource)
        await readCallers()
        await execution.assertHostCurrent?.()
      } while (checkedRevision !== execution.waitRevision())
      signal?.throwIfAborted()
      await preparation(() => this.assertExecutionDirectoryCreationAllowed(input.workspacePath))
      await preparation(() => this.validateOwnedAgentCreation(input, agentSessionId))
      preservePreparedCreation = true
      // Recheck after preparation/authority IO, before the first possibly executing Start.
      if (input.inputRuntimeId !== undefined && input.inputRuntimeId !== (await this.agentCreationAuthority()).runtimeId) throw new AgentMuxError('The original input belongs to another semantic Runtime.', 'RUNTIME_OWNER_MISMATCH')
    assertAgentInputEpoch(optionalInputEpoch(await this.store.readInputEpoch()), input)
      signal?.throwIfAborted()
      await this.assertCreationNotCancelled(createOperationId)
      signal?.throwIfAborted()
      startAttempted = true
      const run = await this.kernel.startPrepared(preparedRequest, lifecycleOperationId, preparedDispatch.runtime).catch(error => {
        if (!(error instanceof AgentMuxError && error.creationFailure?.operationId === lifecycleOperationId &&
          error.creationFailure.disposition === 'not_applied')) {
          const failure = new AgentMuxError(`Agent start is unconfirmed. Inspect the original operation; no start or input was resent. ${error instanceof Error ? error.message : String(error)}`,
            'AGENT_CREATION_UNCONFIRMED', undefined, undefined, undefined,
            { operationId: lifecycleOperationId, disposition: 'unknown' },
            error instanceof AgentMuxError ? error.storageFailure : undefined)
          Object.defineProperty(failure, 'cause', { value: error })
          throw failure
        }
        preservePreparedCreation = false
        throw agentCreationNotAppliedError(error, lifecycleOperationId)
      })
      this.publishExecutableCheckFailure(provider.label, agentSessionId, lifecycleOperationId, originalExecutable, capability, run)
      const now = Date.now()
      const boundInitialInput = bindInitialInput(initialInput, agentSessionId, runRef(run.runId))
      const session: AgentMuxStoredAgentSession = {
        kind: 'agent',
        ...(input.toolExecution ? { toolExecution: input.toolExecution } : {}),
        agentSessionId,
        providerId: input.providerId,
        executorId,
        hostId: 'local',
        workspacePath: input.workspacePath,
        run: runRef(run.runId),
        retiredRuns: [],
        hookBindingId: hookBinding.bindingId,
        hookToken: hookBinding.endpoint.token,
        ...(managedLaunch?.nativeActor ? { nativeActor: managedLaunch.nativeActor } : {}),
        ...(boundInitialInput ? { initialInput: boundInitialInput } : {}),
        ...(executorInvocation ? { executorInvocation: executorInvocation.value } : {}),
        // 只存 hash：raw 凭证已随 env 进了受管进程，Core 这边不再留明文。
        capabilityHash: hashAgentCapability(invocationCapability),
        createdAt: preparedCreation?.createdAt ?? now,
        updatedAt: preparedCreation?.updatedAt ?? now,
        creation: { createOperationId, ...optionalInputEpoch(input.inputEpoch), ...(input.inputRuntimeId === undefined ? {} : { inputRuntimeId: input.inputRuntimeId }), ...(executorInvocation ? { executorInvocationDigest: executorInvocation.digest } : {}), ...(workspaceTrust ? { workspaceTrust } : {}), ...(boundInitialInput?.key ? { initialInputKey: boundInitialInput.key } : {}), initialPrompt: input.prompt?.trim() ? 'unknown' : 'not-requested',
          intentDigest, ...(input.spatialIntent ? { spatialIntent: input.spatialIntent } : {}), ...(input.takeover ? { takeover: input.takeover } : {}), ...(createdBy ? { createdBy } : {}), createdRun: runRef(run.runId),
          ...(initialEnvelope ? { initialMessageId: initialEnvelope.messageId } : {}), ...(contextRequested ? { agentMuxContext: 'unknown' as const } : {}),
          ...(admitted?.origin ? { initialMessageOrigin: admitted.origin } : {}), ...(admitted?.executorRevision ? { executorRevision: admitted.executorRevision } : {}) },
        ...(forkSource ? { forkedFrom: structuredClone(forkSource) } : {}),
        ...(nativeResumeSource ? { nativeHandle: structuredClone(nativeResumeSource.nativeHandle) } : {}),
        ...(launchOptions ? { launchOptions } : {})
      }
      if (
        !launchPrompt.trim() &&
        (input.args?.length ?? 0) === 0 &&
        provider.terminalHandshake &&
        provider.terminalPromptRender
      ) {
        const handshakeOperationId = terminalHandshakeOperationIdentity(
          session.providerId,
          session.run.runId,
          provider.terminalHandshake
        )
        session.terminalPromptReadiness = {
          source: 'initial-composer',
          id: terminalInitialPromptReadinessIdentity(session, handshakeOperationId),
          run: { ...session.run },
          outputCursorBytes: 0
        }
      }
      let readySession = session
      let creationStep: NonNullable<NonNullable<AgentMuxAgentSession['creation']>['failure']>['step'] = 'session-commit'
      try {
        try {
          persisted = await this.registry.commitLifecycle(reservation, session)
        } catch (error) {
          // The replacement is readable but lacks a durable acknowledgement. Keep its healthy Run.
          persisted = this.retainUnconfirmedLifecycle(error, session)
          readySession = persisted
        }
        preservePreparedCreation = false
        creationStep = 'hook-bind'
        await hookBinding.bindRun(run.runId)
        this.pendingLifecycleBindings.delete(lifecycleOperationId)
        creationStep = 'handshake'
        // Hook and terminal observation cannot undo an acknowledged Session commit.
        readySession = await this.ensureTerminalHandshakeOrDegrade(readySession, run)
      } catch (error) {
        if (error instanceof AgentMuxError && error.code === AGENT_TERMINAL_HANDSHAKE_FAILED) {
          readySession = await this.retainCreationFailure(persisted ?? session, creationStep, error, !persisted)
          preservePreparedCreation = !persisted
          this.activateHookBinding(run.runId, hookBinding); this.runPids.set(run.runId, run.pid)
          this.pendingLifecycleBindings.delete(lifecycleOperationId)
          await this.publishCurrentRunState(readySession)
          throw error
        }
        if (!persisted) {
          try {
            const canonical = (await this.store.readMetadata(agentSessionId))
            if (canonical?.run.runId === run.runId && canonical.creation?.intentDigest === intentDigest && canonical.hookBindingId === session.hookBindingId) {
              persisted = this.registry.rememberStartedCreation(canonical); preservePreparedCreation = false
            }
          } catch { /* Retain the durable no-Run seed and real Run while commit outcome is unknown. */ }
        }
        if (persisted && creationStep === 'session-commit') {
          try {
            creationStep = 'hook-bind'; await hookBinding.bindRun(run.runId)
            this.pendingLifecycleBindings.delete(lifecycleOperationId)
            creationStep = 'handshake'; readySession = await this.ensureTerminalHandshakeOrDegrade(persisted, run)
          } catch (observationError) {
            if (observationError instanceof AgentMuxError && observationError.code === AGENT_TERMINAL_HANDSHAKE_FAILED) {
              readySession = await this.retainCreationFailure(persisted, creationStep, observationError, false)
              await this.publishCurrentRunState(readySession)
              throw observationError
            }
            readySession = await this.retainCreationFailure(persisted, creationStep, observationError, false)
            this.activateHookBinding(run.runId, hookBinding); this.runPids.set(run.runId, run.pid)
            this.pendingLifecycleBindings.delete(lifecycleOperationId)
            this.queueNativeIdentityCapture(readySession, input)
            await this.publishCurrentRunState(readySession)
            return { session: this.projectSession(readySession), promptConfirmed: false, creation: readySession.creation! }
          }
        } else {
          preservePreparedCreation = !persisted
          readySession = await this.retainCreationFailure(persisted ?? session, creationStep, error, !persisted)
          this.activateHookBinding(run.runId, hookBinding); this.runPids.set(run.runId, run.pid)
          this.pendingLifecycleBindings.delete(lifecycleOperationId)
          this.queueNativeIdentityCapture(readySession, input)
          await this.publishCurrentRunState(readySession)
          return { session: this.projectSession(readySession), promptConfirmed: false, creation: readySession.creation! }
        }
      }
      this.activateHookBinding(run.runId, hookBinding)
      this.runPids.set(run.runId, run.pid)
      this.queueNativeIdentityCapture(readySession, input)
      this.publishSession(readySession)
      this.publisher.publishRunState(this.projectRun(run, readySession), agentSessionId)
      // A deferred input receipt must precede the history's delivery status. A healthy Run remains
      // available when input confirmation fails; the retained history must not claim it was sent.
      let observedInputConfirmed = false
      try { readySession = await this.continueInitialInput(readySession, run, () => this.assertCreationInputCurrent(session, run)) }
      catch (error) {
        // A Session projection write can fail after the original input owner acknowledged it.
        // Read that exact receipt; neither the failed projection nor this read authorizes Input.
        const original = readySession.initialInput
        if (original?.key) {
          try {
            const receipt = await this.inspectAgentPromptSubmission(original.key)
            observedInputConfirmed = isDeepStrictEqual(receipt?.admission?.inputKey, original.key) &&
              this.postLaunchPromptConfirmed(receipt, original.prompt, original.message)
          } catch { /* The original input remains unconfirmed when its owner is unavailable. */ }
        }
        this.publisher.publish({ type: 'agent-error', agentSessionId, code: 'AGENT_CREATION_RECEIPT_UNCONFIRMED',
          message: `${observedInputConfirmed ? 'The original initial input was confirmed; saving its Session projection is unconfirmed.' : 'The original initial input is retained; its delivery receipt is unconfirmed.'} ${error instanceof Error ? error.message : String(error)}`,
          evidence: { source: 'agentmux', observedAt: Date.now(), run: session.run } })
      }
      const inputConfirmed = observedInputConfirmed || ['launch-carried', 'terminal-confirmed', 'native-admitted'].includes(readySession.initialInput?.state ?? '')
      // Empty deferred text says nothing about context delivery. Native takeover
      // has no separate platform-context carrier; retain its no-input restoration.
      const promptConfirmed = inputConfirmed || !composed.text.trim() && !contextRequested && !input.prompt?.trim()
      if (composed.systemContext) {
        await this.recordMessageAfterSideEffect(
          readySession,
          `system-context:${lifecycleOperationId}`,
          'AgentMux context',
          composed.systemContext,
          now,
          'agentmux',
          { status: promptConfirmed ? 'complete' : 'failed' }
        )
      }
      if (input.prompt?.trim()) {
        await this.recordMessageAfterSideEffect(
          readySession,
          `prompt:${lifecycleOperationId}`,
          'Initial prompt',
          originalPrompt!,
          now,
          'user',
          { status: promptConfirmed ? 'complete' : 'failed',
            ...(!initialEnvelope ? { publicContent: 'confirmed' as const, ...(readySession.initialInput?.key ? { inputRef: readySession.initialInput.key } : {}) } : {}),
            ...(initialEnvelope?.senderSessionId ? { authorAgentSessionId: initialEnvelope.senderSessionId } : {}) }
        )
      }
      const creation: NonNullable<AgentMuxAgentSession['creation']> = {
        createOperationId, ...optionalInputEpoch(input.inputEpoch), ...(input.inputRuntimeId === undefined ? {} : { inputRuntimeId: input.inputRuntimeId }), ...(executorInvocation ? { executorInvocationDigest: executorInvocation.digest } : {}),
        ...(workspaceTrust ? { workspaceTrust } : {}),
        ...(boundInitialInput?.key ? { initialInputKey: boundInitialInput.key } : {}),
        intentDigest,
        ...(input.spatialIntent ? { spatialIntent: input.spatialIntent } : {}), ...(input.takeover ? { takeover: input.takeover } : {}),
        ...(createdBy ? { createdBy } : {}), createdRun: runRef(run.runId),
        ...(initialEnvelope ? { initialMessageId: initialEnvelope.messageId } : {}),
        ...(admitted?.origin ? { initialMessageOrigin: admitted.origin } : {}), ...(admitted?.executorRevision ? { executorRevision: admitted.executorRevision } : {}),
        initialPrompt: input.prompt?.trim() ? (promptConfirmed ? 'confirmed' : 'unconfirmed') : 'not-requested',
        ...(contextRequested || composed.systemContext ? { agentMuxContext: composed.systemContext && inputConfirmed ? 'confirmed' as const : 'unconfirmed' as const } : {})
      }
      // Input has already happened. A save observation failure cannot revoke a healthy Run or
      // authorize sending again. Return the actual receipt; a later read keeps the durable unknown.
      try {
        readySession = await this.updateExactAgentSession(agentSessionId, session.run,
          current => ({ ...current, creation, updatedAt: Date.now() }))
        this.publishSession(readySession)
      } catch {
        try { this.publisher.publish({ type: 'agent-error', agentSessionId,
          code: 'AGENT_CREATION_RECEIPT_UNCONFIRMED',
          message: 'Agent started, but saving its initial delivery receipt is unconfirmed. Read its response before submitting again.',
          evidence: { source: 'user', observedAt: Date.now(), run: session.run } }) } catch { /* Run remains usable. */ }
      }
      if (initialEnvelope) await this.recordInitialMessageDelivery(readySession, initialEnvelope, promptConfirmed)
      return { session: this.projectSession(readySession), promptConfirmed, creation }
    } catch (error) {
      // Successful reservation is this new creation's exclusive no-Start boundary.
      // Existing, claimed and replayed creations never enter this catch.
      creationError = reservation && !startAttempted ? agentCreationNotAppliedError(error, lifecycleOperationId) : error
      throw creationError
    } finally {
      const cleanup: Array<() => Promise<void>> = []
      if (hookBinding && !preservePreparedCreation && ![...this.hookBindings.values()].includes(hookBinding)) {
        const unusedBinding = hookBinding
        cleanup.push(async () => { await unusedBinding.close() })
      }
      if (!preservePreparedCreation) {
        this.pendingLifecycleBindings.delete(lifecycleOperationId)
        // A readable started Session has either committed (which atomically
        // releases creation) or still needs its original uncertain preparation.
        // Neither case authorizes cleanup to release a later Stop reservation.
        if (!persisted && reservation) {
          const ownedReservation = reservation
          cleanup.push(async () => { await this.registry.releaseLifecycle(ownedReservation) })
        }
      }
      if (cleanup.length) await finishAgentCreationCleanup(creationError, cleanup)
    }
  }

  private async publishCurrentRunState(session: AgentMuxStoredAgentSession): Promise<void> {
    try {
      const run = await this.kernel.status(session.run.runId)
      this.publisher.publishRunState(this.projectRun(run, session), session.agentSessionId)
    } catch (error) {
      this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
        code: 'AGENT_RUN_OBSERVATION_UNCONFIRMED',
        message: `Current Run state is unknown. Refresh the original Session. ${error instanceof Error ? error.message : String(error)}`,
        evidence: { source: 'agentmux', run: session.run, observedAt: Date.now() } })
    }
  }

  private async retainCreationFailure(session: AgentMuxStoredAgentSession,
    step: NonNullable<NonNullable<AgentMuxAgentSession['creation']>['failure']>['step'], error: unknown,
    unconfirmedPersistence: boolean): Promise<AgentMuxStoredAgentSession> {
    const failure = { step, code: error instanceof AgentMuxError ? error.code : 'AGENT_CREATION_FLOW_UNCONFIRMED',
      message: (error instanceof Error ? error.message : String(error)).slice(0, 4096) || 'Creation observation is unconfirmed.' }
    let next: AgentMuxStoredAgentSession = { ...session, updatedAt: Math.max(Date.now(), session.updatedAt + 1),
      creation: { ...session.creation!, ...(unconfirmedPersistence ? { persistence: 'unconfirmed' as const } : {}), failure } }
    if (unconfirmedPersistence) next = this.registry.rememberStartedCreation(next)
    else {
      try { next = await this.updateExactAgentSession(session.agentSessionId, session.run, current => ({ ...current,
        creation: { ...current.creation!, failure }, updatedAt: Math.max(current.updatedAt + 1, next.updatedAt) })) }
      catch { /* The actual Run and the returned observation remain available despite this save failure. */ }
    }
    this.publishSession(next)
    if (step === 'hook-bind') this.observeHookRestoreFailure(next, 'binding', error)
    const exited = error instanceof AgentMuxError && error.code === AGENT_TERMINAL_HANDSHAKE_FAILED
    this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
      code: exited ? AGENT_TERMINAL_HANDSHAKE_FAILED : 'AGENT_CREATION_UNCONFIRMED',
      message: exited ? failure.message : `Agent started on Run ${session.run.runId}; ${step} is unconfirmed. Keep this Run and inspect the same creation operation. ${failure.message}`,
      evidence: { source: 'agentmux', observedAt: Date.now(), run: session.run } })
    return next
  }

  /** Reconcile only a real matching started Run; never repeats start, reminder or user input. */
  private async completePreparedCreate(reservation: Extract<AgentMuxLifecycleReservation, { kind: 'create' }>,
    run: CtxmuxAdapterRun | null): Promise<AgentMuxStoredAgentSession> {
    const seed = reservation.preparedCreation
    if (!seed || !run || run.lifecycleOperationId !== reservation.operationId || run.workspacePath !== seed.workspacePath) throw new AgentMuxError(
      'The original creation has no single confirmed matching Run. Its prepared identity is retained; inspect the same operation without resending.',
      'AGENT_CREATION_UNCONFIRMED', undefined, { disposition: 'unknown', confirmedInputBytes: null })
    const initialInput = bindInitialInput(seed.initialInput, seed.agentSessionId, runRef(run.runId))
    const session: AgentMuxStoredAgentSession = { ...structuredClone(seed), run: runRef(run.runId), retiredRuns: [],
      ...(initialInput ? { initialInput } : {}), creation: { ...seed.creation!, ...(initialInput?.key ? { initialInputKey: initialInput.key } : {}),
        createdRun: runRef(run.runId), ...(reservation.creationResolution ? { resolution: { ...reservation.creationResolution.receipt, outcome: 'retained' as const, retainedRun: runRef(run.runId) } } : {}) } }
    let committed: AgentMuxStoredAgentSession | null = null
    try { committed = await this.registry.commitLifecycle(reservation, session) }
    catch (error) {
      try {
        const saved = (await this.store.readMetadata(seed.agentSessionId))
        if (saved?.run.runId === run.runId && saved.creation?.intentDigest === seed.creation?.intentDigest &&
          saved.hookBindingId === seed.hookBindingId && saved.hookToken === seed.hookToken) committed = this.registry.rememberStartedCreation(saved)
      } catch { /* An unknown commit preserves the original prepared identity and actual Run. */ }
      if (!committed) {
        const retained = await this.retainCreationFailure(session, 'session-commit', error, true)
        this.runPids.set(run.runId, run.pid)
        return retained
      }
    }
    let ready = committed!
    try {
      await this.requireHookIngressOwner()
      const binding = this.pendingLifecycleBindings.get(reservation.operationId) ?? this.hookBindings.get(run.runId) ??
        this.hookServer.createBinding(seed.agentSessionId, seed.providerId, seed.hookBindingId, seed.hookToken)
      this.pendingLifecycleBindings.set(reservation.operationId, binding)
      this.activateHookBinding(run.runId, binding)
      await binding.bindRun(run.runId)
      this.pendingLifecycleBindings.delete(reservation.operationId)
    } catch (error) { ready = await this.retainCreationFailure(ready, 'hook-bind', error, false) }
    this.runPids.set(run.runId, run.pid)
    this.publishSession(ready)
    this.publisher.publishRunState(this.projectRun(run, ready), ready.agentSessionId)
    this.publisher.publish(lifecycleObserved(reservation, ready.run))
    this.queueNativeIdentityCapture(ready)
    return ready
  }

  private publishExecutableCheckFailure(label: string, agentSessionId: string, operationId: string,
    executable: string, capability: AgentCapabilitySnapshot, run: CtxmuxAdapterRun): void {
    const observation = unconfirmedExecutableObservation(capability, executable)
    if (!observation) return
    // An unscoped diagnostic reaches System without assigning an error semantic state to this Run.
    this.publisher.publish({ type: 'agent-error', code: 'AGENT_EXECUTABLE_CHECK_UNCONFIRMED',
      message: `Executable preflight for ${label} (Agent ${agentSessionId}, operation ${operationId}) could not be confirmed: ` +
        `${observation.cause.code}: ${observation.cause.message}. Native start returned Run ${run.runId} in ${run.state.type} state; ` +
        'CLI readiness and task completion are separate facts. Original Session controls remain available. ' +
        'Recheck this Executor’s availability in its configuration or through the public executor refresh command. Keep this Session and do not resend unconfirmed input.',
      evidence: { source: 'agentmux', run: runRef(run.runId), observedAt: Date.now() } })
  }

  /**
   * Ensure the provider's managed Hook config is installed before its process starts. This is the
   * F3 launch-time trigger: idempotent (an already-current config is a no-op) and install-and-leave —
   * the config is never uninstalled on stop, because a provider like antigravity shares one global
   * `~/.gemini` file across every concurrent agent and ripping it out would break a running sibling.
   *
   * Best-effort: a native provider whose hook config cannot be written still launches or reattaches.
   * An unscoped diagnostic reaches the existing window notice without marking a healthy Agent failed.
   * Providers whose hooks are not explicit-managed never reach the installer.
   *
   * The launch `env` is threaded into plan resolution because a provider's config dir can be env-derived
   * (hermes reads `$HERMES_HOME`): the installer must target the same dir the launched process will read.
   *
   * `endpoint` comes from the launch or restored Binding. It is what a Provider
   * that writes its **delivery code** into a file needs (opencode's JS plugin runs inside OpenCode's own
   * process and never sees the PTY env), so such a Provider must inline the URL and token at install time.
   * Without a Binding, a Provider that needs it must decline to produce a plan rather than write one
   * carrying a dead token. A connection alone never supplies the Executor's configuration environment.
   */
  private managedHookPlan(provider: AgentProvider, context: AgentManagedHookPlanContext): AgentManagedHookPlan | null {
    let plan: AgentManagedHookPlan | null
    try {
      if (provider.hook.launchCarried && !existsSync(resolveCoreBinPath('agentmux-hook.js'))) {
        throw new AgentMuxError('The launching Core Hook runner is missing. Restore this Core installation and inspect again; the Agent remains available.', 'HOOK_RUNNER_UNAVAILABLE')
      }
      plan = provider.planManagedHooks?.(context) ?? null
    } catch (cause) {
      if (cause instanceof AgentMuxError) throw cause
      throw new AgentMuxError(cause instanceof Error ? cause.message : String(cause), 'HOOK_PLAN_FAILED')
    }
    if (plan && plan.providerId !== provider.id) {
      throw new AgentMuxError(`Managed Hook plan for ${provider.id} belongs to ${plan.providerId}.`, 'HOOK_PLAN_PROVIDER_MISMATCH')
    }
    return plan
  }

  private async ensureManagedHooks(
    provider: AgentProvider,
    workspacePath: string,
    agentSessionId: string,
    env: Readonly<Record<string, string>>,
    endpoint?: { url: string; token: string },
    launchIssue?: import('./types.js').AgentLaunchPlan['hookLaunchIssue']
  ): Promise<boolean> {
    const hookStrategy = provider.catalog.hookStrategy
    if (hookStrategy.kind !== 'native' || hookStrategy.installation === 'unmanaged') return true
    try {
      if (launchIssue) throw new AgentMuxError(launchIssue.message, launchIssue.code)
      if (provider.hook.launchCarried || provider.hook.retainedRuntime) {
        const preparation = this.hookRuntimePreparation ??= prepareManagedHookRuntime(this.hookInstaller.stateDirectory)
        try { this.hookRuntime = await preparation }
        catch (error) {
          if (this.hookRuntimePreparation === preparation) this.hookRuntimePreparation = undefined
          throw error
        }
      }
      const plan = this.managedHookPlan(provider, { workspacePath, env, ...(endpoint ? { endpoint } : {}) })
      if (hookStrategy.installation === 'launch-carried') return true
      if (!plan) throw new AgentMuxError('The exact managed Hook planning context is unavailable.', 'HOOK_PLAN_CONTEXT_UNAVAILABLE')
      await this.hookInstaller.ensure(plan)
      return true
    } catch (error) {
      this.publisher.publish({
        type: 'agent-error',
        code: error instanceof AgentMuxError ? error.code : 'HOOK_INSTALL_FAILED',
        message: `Managed Hook configuration for ${provider.label} (Agent ${agentSessionId}) could not be repaired. ` +
          `The Agent continues; status Hook delivery is unconfirmed. Check its configuration permissions and retry recovery. ${
          error instanceof Error ? error.message : String(error)
        }`,
        evidence: { source: 'user', observedAt: Date.now() }
      })
      return false
    }
  }

  /**
   * Accept the Provider's folder-trust prompt for an AgentMux-owned home before its launch, so the
   * first input reaches a composer instead of the prompt. Any failure leaves the launch unchanged:
   * the native prompt still appears and the person can answer it in the terminal.
   */
  private async prepareOwnedWorkspaceTrust(
    provider: AgentProvider,
    workspacePath: string,
    agentSessionId: string,
    env: Readonly<Record<string, string>>,
    lifecycleOperationId: string,
    toolExecution?: import('./agent-tool-execution.js').AgentToolExecutionBinding
  ): Promise<AgentWorkspaceTrustPreparation | undefined> {
    if (!provider.prepareOwnedWorkspaceTrust) return
    // Core physical ownership is a hard launch prerequisite and must never enter the soft
    // Provider trust-record catch below. Legacy Mote/home discovery keeps its old soft semantics.
    const coreOwnedTarget = toolExecution && this.store instanceof AgentMuxFileAgentSessionStore && this.creationAuthority &&
      this.agentWorkspaceDirectory().locate(agentSessionId).agentWorkspace.workspacePath === workspacePath
      ? await this.validateOwnedAgentCreation({ providerId: provider.id, workspacePath, toolExecution }, agentSessionId)
      : undefined
    let step: AgentWorkspaceTrustPreparation['step'] = 'home-identity'
    let result: AgentWorkspaceTrustPreparation
    try {
      let target: string
      let ownedRoot: string | undefined
      if (coreOwnedTarget) {
        target = coreOwnedTarget
        ownedRoot = coreOwnedTarget
      } else {
        target = await realpath(resolve(workspacePath))
        const roots = await this.ownedWorkspaceRoots(workspacePath)
        // Host identity is exact. Descendants, including nested repositories and links out of a
        // home, never inherit permission to mutate the Provider's trust record.
        for (const root of roots) {
          if (await realpath(resolve(root)) === target) { ownedRoot = target; break }
        }
      }
      if (!ownedRoot) return
      step = 'trust-record'
      const receipt = await provider.prepareOwnedWorkspaceTrust({ ownedRoot, workspacePath: target, env })
      result = parseWorkspaceTrustPreparation({ lifecycleOperationId, workspacePath, step, status: receipt.status,
        trustKey: receipt.trustKey, code: receipt.code, ...(receipt.issue ? { issue: receipt.issue.slice(0, 4096) } : {}), observedAt: Date.now() })
    } catch (error) {
      result = { lifecycleOperationId, workspacePath, step, status: 'unconfirmed', trustKey: null,
        code: 'AGENT_WORKSPACE_TRUST_UNCONFIRMED', issue: (error instanceof Error ? error.message : String(error)).slice(0, 4096), observedAt: Date.now() }
    }
    if (result.status === 'unconfirmed') this.publisher.publish({ type: 'agent-error', agentSessionId, code: result.code,
      message: `${provider.label} folder trust preparation is unconfirmed; the Agent launch continues. Inspect the original startup and retained input. ${result.issue ?? ''}`.trim(),
      evidence: { source: 'agentmux', observedAt: result.observedAt } })
    return result
  }

  async reattachAgent(agentSessionId: string, afterByte?: number, view: AgentMuxRunAttachmentView = 'raw'): Promise<AgentMuxAgentAttachment> {
    const { session, attached } = await this.attachAgentRun(agentSessionId, afterByte, undefined, view)
    this.publisher.publishRunState(this.projectRun(attached.run, session), agentSessionId)
    return {
      session: this.projectSession(session),
      attachment: {
        ...attached,
        run: this.projectRun(attached.run, session),
      }
    }
  }

  /** Observe one Agent's raw bytes without replacing the client host's visible Attachment. */
  async observeAgentOutput(agentSessionId: string, afterByte: number,
    listener: (event: AgentMuxClientEvent) => void): Promise<AgentMuxAgentAttachment & { close(): Promise<void> }> {
    this.requireConnected()
    const session = await this.resolveRawAgentSession(agentSessionId)
    const publisher = new AgentMuxClientEventPublisher()
    publisher.onEvent(listener)
    const off = this.publisher.onStatusEvent(event => {
      // This observation receives faults and Gaps from its own Attachment below.
      // A shared workflow, input or another reader's diagnostic cannot establish
      // failure of this healthy raw-output lane merely by naming the same Run.
      if (event.type === 'connection-state' && event.state !== 'restored') publisher.publish({
        type: 'agent-error', agentSessionId, code: 'CONTROL_UNAVAILABLE',
        message: 'This output reader lost its Runtime connection. Reconnect using the original byte cursor.',
        evidence: { source: 'run-process', observedAt: Date.now(), run: session.run }
      })
    })
    let closed = false
    let observation: Awaited<ReturnType<CtxmuxRunAdapter['observeOutput']>> | undefined
    let publishedThroughByte: number | null = null
    const close = async () => { if (closed) return; closed = true; off(); publisher.dispose(); await observation?.close() }
    try {
      observation = await this.kernel.observeOutput(session.run.runId, afterByte, event => {
        if (closed) return
        if (event.type === 'data') {
          publishedThroughByte = event.endByte
          publisher.publishRunEvent(event, this.projectSession(session))
        }
        else if (event.type === 'exit') publisher.publish({
          type: 'process-state', agentSessionId, run: session.run, state: event.state.type,
          pid: observation?.run.pid ?? null,
          ...(event.state.type === 'exited' ? { exitCode: event.state.code,
            ...(event.state.signal === null ? {} : { exitSignal: event.state.signal }) } : {}),
          evidence: { source: 'run-process', observedAt: event.observedAt, run: session.run }
        })
        else if (event.type === 'error' || event.type === 'gap') publisher.publish({
          type: 'agent-error', agentSessionId, code: event.type === 'error' ? event.error.code : 'OUTPUT_GAP',
          message: event.type === 'error' ? event.error.message : 'This reader missed a continuous output range. Reconnect from its original cursor.',
          evidence: { source: 'terminal-output', observedAt: Date.now(), run: session.run,
            ...(event.type === 'gap' ? { outputGap: { kind: 'live-stream', latestOutputBytes: event.latestOutputBytes,
              publishedThroughByte, representation: 'raw', causes: event.causes, observation: event.observation } } : {}) }
        })
      })
      publishedThroughByte ??= observation.replay.at(-1)?.endByte ?? null
      if (this.requireAgentSession(agentSessionId).run.runId !== session.run.runId) throw new AgentMuxError(
        'Agent Session changed while the output reader was being established.', 'STALE_AGENT_SESSION_BINDING')
      this.assertAgentRun(session, observation.run)
      return { session: this.projectSession(session), attachment: { ...observation,
        run: this.projectRun(observation.run, session) }, close }
    } catch (error) { await close(); throw error }
  }

  /**
   * 重建一个 Agent Run 的实时 attachment——**唯一**的 attach 实现，`reattachAgent`（用户显式 attach）与
   * `republishLiveRunState`（重连后自动重建字节泵）都走这里。它承的那几件事一处都不能少，也一处都不能
   * 在别处再抄一遍：身份校验（`assertAgentRun` + 陈旧绑定闸）、失败回滚（rollback detach）、pid 与输入
   * 游标记账。第二份平行实现必然与这份漂移，所以两条路共用这一处。
   *
   * 只做重建与记账，**不**发 process-state、也**不**把 replay 交出去：两个调用方对这两件事的处置不同
   * （reattachAgent 把 replay 回给调用者、由渲染端应用；republish 没有调用者，得把 replay 当事件补发），
   * 所以留给调用方。新消费者默认从保留输出起点读取；同进程重连显式传入 Attachment 已发布的边界。
   * 该位置不是 Renderer 已绘制的确认，也不是完整的 VT checkpoint。
   */
  private async attachAgentRun(
    agentSessionId: string,
    afterByte = 0,
    beforeLive?: (snapshot: CtxmuxAdapterAttachment, session: AgentMuxStoredAgentSession) => void,
    view: AgentMuxRunAttachmentView = 'raw',
    observationOrigin?: AgentMuxObservationOrigin
  ): Promise<{ session: AgentMuxStoredAgentSession; attached: CtxmuxAdapterAttachment }> {
    this.requireConnected()
    const session = await this.resolveRawAgentSession(agentSessionId)
    const validate = (snapshot: CtxmuxAdapterAttachment): void => {
      const current = this.requireAgentSession(agentSessionId)
      if (current.run.runId !== session.run.runId) {
        throw new AgentMuxError('Agent Session changed while its Run was being attached.', 'STALE_AGENT_SESSION_BINDING')
      }
      this.assertAgentRun(session, snapshot.run)
    }
    const attached = await this.kernel.attach(session.run.runId, afterByte,
      beforeLive || observationOrigin ? (snapshot) => { validate(snapshot); beforeLive?.(snapshot, session) } : undefined,
      view, Boolean(observationOrigin))
    try {
      validate(attached)
    } catch (error) {
      try {
        await this.kernel.detach(attached.run.runId)
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Agent reattach rollback failed.')
      }
      throw error
    }
    this.runPids.set(attached.run.runId, attached.run.pid)
    // 恢复路径：实时通道又通了，撤下「输出通道断了」的降级事实。放在这处共享核心而非两个调用方各自
    // 抄一遍——它对两条路（自动重连 / 用户 Resume）的处置相同，不像 process-state/replay 那样分叉。
    // 缺席即 no-op（clearOutputChannel 早退），所以对没进过降级的正常 attach 零成本。
    await this.clearOutputChannel(session, observationOrigin)
    return { session: this.requireAgentSession(agentSessionId), attached }
  }

  async ensureAgentContinuity(
    input: AgentMuxAgentContinuityInput, context?: AgentInputCallContext
  ): Promise<AgentMuxAgentContinuityResult> {
    if (input.messageInputRef) {
      const ref = validateAgentInputWaitRef(input.messageInputRef)
      safeId(input.operationId, 'Agent continuity operation id')
      if (input.input || input.trigger !== 'input' || ref.key.kind !== 'message' ||
          ref.key.agentSessionId !== input.agentSessionId || !sameRun(ref.key.expectedRun, input.expectedRun)) throw new AgentMuxError(
        'Recovery must address this exact original message and Session Run.', 'INVALID_AGENT_CONTINUITY')
      // Rejoin through the original input owner so a persisted identity never
      // becomes authority. Already claimed inputs remain observation-only.
      const resumed = await this.rejoinAgentInputWaiting({ ref }, context)
      input = { ...input, messageInputRef: resumed.ref }
    }
    return await this.recovery.ensureAgentContinuity(input, context)
  }

  /** Freeze an already saved message; recovery never creates a second authored prompt. */
  private async prepareContinuityMessage(ref: AgentInputWaitRef, lifecycleOperationId: string): Promise<AgentMuxContinuityMessageInput> {
    ref = validateAgentInputWaitRef(ref)
    const saved = await this.messageQueue.inspectInput({ key: ref.key })
    if (!saved || ref.key.kind !== 'message' || saved.intent.source.kind !== 'message' ||
        !isDeepStrictEqual(saved.control.ref, ref)) throw new AgentMuxError(
      'Recovery requires the exact original saved message and waiting generation.', 'AGENT_INPUT_READ_UNCONFIRMED')
    const admissionIntent = saved.intent.admissionIntent
    if (admissionIntent.kind === 'native-conversation' && (saved.intent.environment.nativeHandle?.kind !== 'provider' ||
        admissionIntent.source.providerId !== saved.intent.environment.nativeHandle.providerId ||
        admissionIntent.source.nativeSessionId !== saved.intent.environment.nativeHandle.sessionId)) throw new AgentMuxError(
      'The selected native input does not address this original recoverable conversation. Its input is retained.', 'AGENT_PROMPT_SOURCE_CHANGED')
    const original = await this.messageQueue.readByOperationId(saved.intent.source.originalControlOperationId)
    if (!original || original.envelope.messageId !== ref.key.messageId ||
        original.envelope.recipientSessionId !== ref.key.agentSessionId || original.envelope.recipientRunId !== ref.key.expectedRun.runId ||
        typeof saved.intent.source.promptWire !== 'string') throw new AgentMuxError(
      'The original message recipe is unavailable. Its saved input is retained.', 'AGENT_INPUT_READ_UNCONFIRMED')
    const key = agentInputDeliveryKey(saved.control)
    if (key.kind !== 'message' || !sameRun(key.expectedRun, ref.key.expectedRun)) throw new AgentMuxError(
      'The original message already has a different Run delivery.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    const prior = await this.inspectAgentPromptSubmission(key), claim = prior?.admission
    if (claim) {
      if (claim.transport !== 'launch' || claim.launch.plan.lifecycleOperationId !== lifecycleOperationId || !claim.intent?.message ||
          !isDeepStrictEqual(claim.inputDispatch?.ref, ref)) throw new AgentMuxError(
        'The original message already belongs to another input operation.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      return { ref, key, admissionIntent, lifecycleOperationId, prompt: claim.intent.prompt, message: claim.intent.message, plan: claim.launch.plan }
    }
    const envelope = original.envelope, context = this.inputWaitingContexts.get(agentInputJournalKey(ref.key))
    const userContent = context?.input.prompt ?? (saved.intent.source.representation === undefined && envelope.channelQuote
      ? saved.intent.source.promptWire : renderAgentMuxMessageEnvelope(envelope))
    return { ref, key, admissionIntent, lifecycleOperationId, prompt: saved.intent.source.promptWire, message: {
      userContent, ...(saved.intent.source.representation?.reminder ? { systemContext: saved.intent.source.representation.reminder } : {}),
      ...(envelope.sender.kind === 'external' ? { authorExternal: structuredClone(envelope.sender) }
        : envelope.sender.kind === 'agent-session' ? { authorAgentSessionId: envelope.sender.agentSessionId } : { authorHuman: true }),
      sourceChannel: original.sourceChannel ?? 'agent-message', ...(original.sourceDevice ? { sourceDevice: original.sourceDevice } : {})
    } }
  }

  /** The original journal gate wins before Start; no bytes or new-Run key are invented. */
  private async claimContinuityMessage(recipe: AgentMuxContinuityMessageInput, plan: import('./types.js').AgentLaunchPromptInputPlan): Promise<void> {
    const { ref, key } = recipe
    await withAgentInputClaimLease(this.store, this.messageQueue.queueId, key, async lease => {
      const frozen = await this.prepareContinuityMessage(ref, recipe.lifecycleOperationId)
      if (!isDeepStrictEqual(frozen.key, key) || !isDeepStrictEqual(frozen.admissionIntent, recipe.admissionIntent) || recipe.lifecycleOperationId !== plan.lifecycleOperationId || frozen.prompt !== recipe.prompt ||
          !isDeepStrictEqual(frozen.message, recipe.message) || frozen.plan && !isDeepStrictEqual(frozen.plan, plan)) throw new AgentMuxError(
        'The original recovery message recipe changed before Start.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      const prior = await this.inspectAgentPromptSubmission(key)
      // A durable claim may have reached Start already. Only lifecycle reconciliation can observe it.
      if (prior) throw new AgentMuxError('The original launch claim is already present; inspect its original Start.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
      const context = this.inputWaitingContexts.get(agentInputJournalKey(ref.key))
      if (!context || !isDeepStrictEqual(context.ref, ref) || context.controller.signal.aborted) throw new AgentMuxError(
        'The original message requires its current author owner before recovery dispatch.', 'EXTERNAL_AUTHOR_REQUIRED', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
      const saved = (await this.messageQueue.inspectInput({ key: ref.key }))!
      const reservation = await this.store.loadResumeCorrelation(key.agentSessionId, recipe.lifecycleOperationId)
      if (!reservation?.preparedSession || !reservation.preparedDispatch ||
          !isDeepStrictEqual(reservation.preparedSession.continuity?.messageInput, { ...recipe, plan })) throw new AgentMuxError(
        'The original prepared message lifecycle is unavailable. No Start was dispatched.', 'AGENT_INPUT_READ_UNCONFIRMED')
      const preparedSession = reservation.preparedSession, preparedDispatch = reservation.preparedDispatch
      await this.withExecutionDirectoryAdmission(preparedSession.workspacePath, () => this.store.prepareResume(reservation, preparedSession, preparedDispatch))
      const carrier = { kind: 'launch' as const, lifecycleOperationId: recipe.lifecycleOperationId, reservationId: reservation.reservationId }
      const assertTarget = (session: AgentMuxAgentSession) => {
        if (!sameRun(session.run, key.expectedRun) || saved.intent.environment.providerId !== session.providerId ||
            saved.intent.environment.executorId !== session.executorId ||
            !matchesProviderNativeSessionTarget(saved.intent.environment.nativeHandle, plan.nativeTarget) ||
            !matchesProviderNativeSessionTarget(plan.nativeTarget, session.nativeHandle)) throw new AgentMuxError(
          'The original message recovery target changed before Start.', 'AGENT_PROMPT_SOURCE_CHANGED')
      }
      const intent = normalizePromptInputIntent({ run: key.expectedRun, ownerInstanceId: this.kernel.identity().daemonInstanceId,
        prompt: recipe.prompt, message: recipe.message, plan, execution: 'immediate', admissionIntent: saved.intent.admissionIntent })
      const beforeClaim = async () => {
        try {
          await observePromptInput(context.controller.signal, async () => { await context.authority?.assertCurrent() })
          context.controller.signal.throwIfAborted()
          assertTarget(await this.currentStoredAgentSession(key.agentSessionId))
        } catch (error) {
          throw new AgentMuxError(error instanceof Error ? error.message : String(error),
            error instanceof AgentMuxError ? error.code : 'AGENT_PROMPT_PREPARATION_FAILED', undefined,
            { disposition: 'not_applied', confirmedInputBytes: 0 })
        }
      }
      await beforeClaim()
      const inputDispatch = await this.messageQueue.authorizeInputDispatch(ref, context.controller.signal, { key,
        claimsAbsent: async () => !await this.inspectAgentPromptSubmission(key),
        assertTarget: async () => { assertTarget(await this.currentStoredAgentSession(key.agentSessionId)) } },
        { lease, carrier, ...(saved.control.state === 'dispatch-authorized' ? { continueOriginalGate: true as const } : {}) })
      if (!inputDispatch) throw new AgentMuxError('The original waiting generation stopped before dispatch.', 'AGENT_INPUT_WAIT_STOPPED', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
      await this.updateExactAgentSession(key.agentSessionId, key.expectedRun, current => {
        assertTarget(current)
        const { terminalPromptSubmission: _terminal, ...original } = current
        return { ...original, promptCompletionAdmission: {
          inputKey: key, inputDispatch, submissionId: agentPromptInputId(key), operationId: agentPromptInputId(key),
          intent, transport: 'launch', acknowledged: false, launch: { plan, outcome: 'claimed' }
        }, updatedAt: Math.max(current.updatedAt, Date.now()) }
      }, undefined, context.authority?.binding)
      await this.recordAcceptedInput(key, Date.now())
      try { await observePromptInput(context.controller.signal, async () => { await context.authority?.assertCurrent() }) }
      catch (error) {
        // This invocation owns the newly persisted claim and has not returned to
        // the lifecycle Start caller. There cannot yet be a process side effect.
        await this.settleContinuityMessage({ ...recipe, plan }, { outcome: 'not-applied' })
        throw new AgentMuxError(error instanceof Error ? error.message : String(error), 'AGENT_PROMPT_INPUT_NOT_APPLIED',
          undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
      }
      context.controller.abort()
    })
  }

  /** Settle only the original admission from the exact Runtime Start receipt. */
  private async settleContinuityMessage(recipe: AgentMuxContinuityMessageInput,
    result: { outcome: 'launch-carried'; run: AgentMuxRunRef } | { outcome: 'not-applied' | 'unknown' }): Promise<void> {
    const key = recipe.key, prior = await this.inspectAgentPromptSubmission(key), claim = prior?.admission
    if (!prior || claim?.transport !== 'launch' || !recipe.plan || !isDeepStrictEqual(claim.launch.plan, recipe.plan) ||
        !isDeepStrictEqual(claim.inputDispatch?.ref, recipe.ref) || claim.intent?.prompt !== recipe.prompt ||
        !isDeepStrictEqual(claim.intent.message, recipe.message) || !isDeepStrictEqual(claim.intent.admissionIntent, recipe.admissionIntent)) throw new AgentMuxError(
      'The exact original launch input claim is unconfirmed.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
    if (claim.launch.outcome === 'launch-carried' || claim.launch.outcome === 'not-applied') {
      if (claim.launch.outcome !== result.outcome || result.outcome === 'launch-carried' &&
          !sameRun(claim.launch.receipt!.run, result.run)) throw new AgentMuxError(
        'The original launch input already has another settled receipt.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    } else if (claim.launch.outcome !== result.outcome) {
      const next: import('./types.js').AgentPromptSubmissionRecord = { ...prior, admission: { ...claim, acknowledged: result.outcome === 'launch-carried',
        ...(result.outcome === 'not-applied' ? { notApplied: true } : {}), launch: result.outcome === 'launch-carried'
          ? { plan: claim.launch.plan, outcome: result.outcome, receipt: { kind: 'runtime-launch' as const,
            operationId: recipe.lifecycleOperationId, run: result.run, observedAt: Date.now() } }
          : { plan: claim.launch.plan, outcome: result.outcome } } }
      await this.store.settlePromptAdmission(prior, next)
    }
    if (result.outcome === 'launch-carried') await this.recordLaunchMessageDelivery(key)
    try {
      const receipt = await this.inspectAgentInput({ key: recipe.ref.key })
      if (receipt) await this.publishInputReceipt(receipt)
    } catch (error) { this.publishInputConversationFailure(key, error) }
  }

  /** Queue projection failure cannot undo an exact durable launch receipt. Rejoin repairs this same record. */
  private async recordLaunchMessageDelivery(key: AgentPromptInputKey): Promise<void> {
    if (key.kind !== 'message') return
    try { await this.messageQueue.recordDelivery(key.messageId, 'delivered') }
    catch (error) {
      this.publisher.publish({ type: 'agent-error', agentSessionId: key.agentSessionId, code: 'AGENT_INPUT_RECORDING_UNCONFIRMED',
        message: `The original launch receipt is confirmed; message delivery bookkeeping is unconfirmed. Rejoin the original input to repair it: ${error instanceof Error ? error.message : String(error)}`,
        evidence: { source: 'agentmux', observedAt: Date.now(), run: key.expectedRun } })
    }
  }

  /** Change the original durable intent; never stop its Run or replay its pending input. */
  async controlAgentContinuity(value: AgentMuxContinuityControlInput,
    context?: Pick<AgentInputCallContext, 'requestSignal' | 'assertCurrent'> & { caller?: { agentSessionId: string; capability: string } }
  ): Promise<AgentMuxContinuityControlResult> { return await this.recovery.controlAgentContinuity(value, context) }

  /** Stop only the explicitly named generation, then restore its exact native conversation without input. */
  async restartAgent(value: AgentMuxAgentRestartInput): Promise<AgentMuxAgentSession> { return await this.recovery.restartAgent(value) }

  /** Read the original restart progress. Never starts, stops or submits input. */
  async inspectAgentRestart(value: AgentMuxAgentRestartIdentity): Promise<AgentMuxAgentRestartInspection> { return await this.recovery.inspectAgentRestart(value) }

  async resumeAgent(input: AgentMuxAgentResumeInput): Promise<AgentMuxAgentSession> { return await this.recovery.resumeAgent(input) }

  /** Explicitly continue an exact retired native conversation; reading history never calls this. */
  async reopenAgent(input: AgentMuxAgentReopenInput): Promise<AgentMuxAgentSession> { return await this.recovery.reopenAgent(input) }

  /** Complete an explicitly requested original operation; never launches, inputs or stops a Run. */
  async reconcileAgentReopen(input: Pick<AgentMuxAgentReopenInput, 'agentSessionId' | 'expectedRetiredAt' | 'operationId'>): Promise<AgentMuxAgentSession> { return await this.recovery.reconcileAgentReopen(input) }

  async respawnAgent(input: AgentMuxAgentRespawnInput): Promise<AgentMuxAgentSession> {
    const previous = this.requireAgentSession(input.previousAgentSessionId)
    const agentSessionId = input.agentSessionId ?? mintAgentSessionId()
    if (agentSessionId === previous.agentSessionId) {
      throw new AgentMuxError('Respawn must create a new Agent Session identity.', 'AGENT_SESSION_ID_REUSE')
    }
    const { previousAgentSessionId: _previousAgentSessionId, ...launch } = input
    return await this.createAgent({
      ...launch,
      agentSessionId,
      providerId: previous.providerId,
      executorId: previous.executorId,
      workspacePath: previous.workspacePath
    })
  }

  async writeAgent(input: AgentMuxAgentWriteInput, context?: AgentRawInputCallContext): Promise<AgentMuxRunInputAck> {
    this.requireConnected()
    const call = this.rawInputCall(context)
    const session = await observePromptInput(call.signal, () => this.resolveRawAgentSession(input.agentSessionId))
    call.check()
    if (!sameRun(session.run, input.expectedRun)) {
      throw new AgentMuxError('Agent Session changed before native input.', 'STALE_AGENT_SESSION')
    }
    if (input.source !== 'user' && input.source !== 'terminal-protocol') {
      throw new AgentMuxError('Native input must declare its user or terminal-protocol source.', 'INVALID_AGENT_INPUT_SOURCE')
    }
    return await this.writeAgentInput(session, input.data, input.source, 'write', readInputObservationField(input), call)
  }

  async pasteAgent(input: AgentMuxAgentPasteInput, context?: AgentRawInputCallContext): Promise<AgentMuxRunInputAck> {
    this.requireConnected()
    const call = this.rawInputCall(context)
    const session = await observePromptInput(call.signal, () => this.resolveRawAgentSession(input.agentSessionId))
    call.check()
    if (!sameRun(session.run, input.expectedRun)) {
      throw new AgentMuxError('Agent Session changed before paste.', 'STALE_AGENT_SESSION')
    }
    const plan = this.providers.get(session.providerId).planPromptInput(input.text)
    return await this.writeAgentInput(session, (plan.kind === 'render-then-submit' || plan.kind === 'payload-then-submit')
      ? plan.payload
      : input.terminalData, 'user', 'paste', readInputObservationField(input), call)
  }

  private async readAutomaticInputOpportunity(id: string): Promise<AutomaticInputOpportunity | null> {
    if (!this.registry.has(id)) return null
    // The path is a fact of the Provider's contribution; only a native idle queue reads Runtime state.
    const automatic = automaticNotification(this.providers.get(this.registry.get(id).providerId))
    if (automatic !== 'idle-queue') return { automatic }
    const current = await this.registry.refresh(id, this.registry.get(id).run)
    const run = await this.requireCurrentAgentRun(current)
    const session = this.projectSession(current)
    const provider = this.providers.get(session.providerId)
    const observation = { automatic, session, inputByte: run.acceptedInputBytes }
    if (agentTurnCompletionIdentity(session)) return observation
    if (session.semanticStatus?.state === 'working' || session.currentActivity?.state === 'active') {
      return observation
    }
    try {
      const evidence = await provider.readPromptExecutionEvidence?.(await this.providerNativeContext(session, run))
      if (evidence?.state === 'idle') return { ...observation, nativeIdle: evidence }
      if (!evidence) return { ...observation, unavailable: new AgentMuxError('The Provider initial idle opportunity is unconfirmed. Inspect the original Session or read its retained Inbox.', 'AGENT_TURN_END_UNCONFIRMED') }
      return observation
    } catch (error) { return { ...observation, unavailable: error } }
  }
  private async readMoteInputSource(origin: MoteInputOrigin): Promise<{input: import('./mote/input.js').MoteInputObservation['input']; key?: AgentPromptInputKey; text:string|null; confirmedQuestion?:import('./mote/input.js').MoteInputObservation['confirmedQuestion']; result?: import('./mote/input.js').MoteInputObservation['result']}> {
    if (origin.kind === 'interaction') {
      const receipt = await this.inspectAgentInteractionOperation({agentSessionId:origin.agentSessionId,operationId:origin.operationId})
      if (!receipt || receipt.run.runId !== origin.runId || ['saved','unknown'].includes(receipt.delivery)) return {input:'unconfirmed',text:null}
      if(receipt.authorHuman!==true)return {input:'interaction-confirmed',text:null}
      return {input:'interaction-confirmed',text:null,result:{kind:'interaction',requestId:receipt.response.requestId,responseKind:receipt.response.kind,
        delivery:receipt.delivery,nativeAdoption:receipt.nativeAdoption,nativeCompleted:Boolean(receipt.nativeCompleted),
        ...(receipt.response.kind === 'permission' ? {decision:receipt.response.decision.outcome === 'selected' ? receipt.response.decision.optionId : 'cancelled'} : {})}}
    }
    const saved = await this.messageQueue.inspectInput({key:origin.key})
    const key = saved ? agentInputDeliveryKey(saved.control) : origin.key
    const receipt = await this.inspectAgentInput({key:origin.key}), claim = receipt?.admission ?? await this.inspectAgentPromptSubmission(key)
    const source = saved?.intent.source.kind === 'prompt' ? saved.intent.source : undefined
    const message = claim?.admission?.intent?.message ?? claim?.launch?.message
    const status = receipt?.status ?? (claim?.admission?.acknowledged
      ? claim.admission.transport === 'native' && claim.admission.native.outcome === 'admitted' ? 'admitted'
        : claim.admission.transport === 'pty' ? 'terminal-confirmed' : 'unknown' : 'unknown')
    if(source?.authorHuman!==true && message?.authorHuman!==true)return {input:status==='unknown'?'unconfirmed':status,text:null,key}
    const question=message?.questionReply
    return {input:status === 'unknown' ? 'unconfirmed' : status,text:question ? null : source?.prompt ?? message?.userContent ?? null,key,
      ...(question && status === 'admitted' ? {confirmedQuestion:{source:question.source,turnId:question.turnId,recordId:question.recordId,questionIds:question.questionIds}} : {})}
  }
  async inspectMoteInput(input: {agentSessionId:string; observationId:string; caller?:{agentSessionId:string;capability:string}}): Promise<MoteInputInspection|null> {
    const original = await this.messageQueue.readMoteInputObservation(safeId(input.observationId,'Original Mote input observation'))
    if (!original) return null
    if (moteInputMember(original.origin) !== input.agentSessionId) throw new AgentMuxError('The original input observation belongs to another member.', 'MOTE_INPUT_OBSERVATION_MISMATCH')
    if (input.caller) {
      await this.authorizeRetainedAgentCaller(input.caller.capability,input.caller.agentSessionId)
      if (input.caller.agentSessionId !== input.agentSessionId && (original.binding?.primary.hostId !== 'local' || input.caller.agentSessionId !== original.binding.primary.agentSessionId))
        throw new AgentMuxError('Only this original member or its frozen primary may read this shared input observation.', 'CONTROL_PERMISSION_DENIED')
    }
    return await this.moteInputs.inspect(original.id)
  }

  async submitAgentPrompt(input: AgentMuxAgentPromptInput, context?: AgentInputCallContext): Promise<void | AgentInputSubmissionReceipt | import('./mote/input.js').MoteInputSubmissionReference> {
    assertAgentInputEpoch(await this.currentStoredAgentSession(input.agentSessionId), input)
    const origin: MoteInputOrigin = {kind:'prompt',key:{kind:'prompt',agentSessionId:input.agentSessionId,expectedRun:input.expectedRun,submissionId:input.operationId}}
    const observationId = await this.moteInputs.prepare(origin,input.moteSource,input.authorHuman === true && !context?.externalAuthor)
    try {
      const receipt = await this.submitAgentPromptOwned(input,context)
      return observationId ? receipt ? {...receipt,moteObservationId:observationId} : {moteObservationId:observationId,inputKey:origin.key} : receipt
    }
    finally { if (input.moteSource) this.moteInputs.changed(input.agentSessionId) }
  }

  /** Only a committed cut may confirm that the superseded Run never claimed a scheduled input. */
  async supersededScheduledInputWasUnclaimed(value: ScheduledInputRecoverySource, options: { signal?: AbortSignal } = {}): Promise<boolean> {
    const source = parseScheduledInputRecoverySource(value), expectedRun = source.reference.inputKey.expectedRun
    options.signal?.throwIfAborted()
    this.requireConnected()
    try {
      const run = await this.kernel.status(expectedRun.runId)
      if (run.runId !== expectedRun.runId || run.state.type === 'running') return false
    } catch (error) {
      if (!(error instanceof AgentMuxError) || error.code !== 'CTXMUX_run_not_found') throw error
      return false
    }
    // Observe the journal after the old Run is unable to admit fresh input.
    return await this.store.supersededScheduledInputWasUnclaimed(source, options.signal)
  }
  private async submitAgentPromptOwned(input: AgentMuxAgentPromptInput, context?: AgentInputCallContext): Promise<void | AgentInputSubmissionReceipt> {
    const signal = context?.requestSignal && input.signal ? AbortSignal.any([context.requestSignal, input.signal]) : context?.requestSignal ?? input.signal
    signal?.throwIfAborted()
    let authority = this.inputCallAuthority(undefined, context)
    let storageRetries = 0
    // Only reads and the original intent's durable save enter this retry scope.
    // Neither the accepted waiting owner nor any Native call runs inside it.
    const readOrSave = async <T>(operation: () => Promise<T>): Promise<T> => {
      for (;;) {
        signal?.throwIfAborted()
        try { return await operation() }
        catch (error) {
          const delay = INPUT_INTAKE_RETRY_DELAYS[storageRetries]
          if (!input.admissionIntent || delay === undefined || !canWaitForInputStorage(error)) throw error
          storageRetries++
          await waitForInputStorage(delay, undefined, { signal }).catch(error => { signal?.throwIfAborted(); throw error })
        }
      }
    }
    if ('inputContextSource' in input || 'inputContextCaptureProof' in input || 'promptWire' in input) throw new AgentMuxError('Input producer facts come from the original Host, not prompt arguments.', 'INVALID_AGENT_PROMPT')
    if (input.inputContext !== undefined && input.inputContextCapture !== undefined) throw new AgentMuxError('A captured input carries its original reference, not a second page declaration.', 'INVALID_INPUT_CONTEXT_CAPTURE')
    input = { ...input, ...(input.inputContextCapture === undefined ? {} : { inputContextCapture: parseAgentInputContextCaptureReference(input.inputContextCapture) }), ...(input.inputContext === undefined ? {} : { inputContext: parseBrowserInputContext(input.inputContext) }), expectedRun: { ...input.expectedRun },
      ...(input.admissionIntent ? { admissionIntent: { ...input.admissionIntent } } : {}) } as AgentMuxAgentPromptInput
    if ('authorAgentSessionId' in input) throw new AgentMuxError('Agent authors must use submitAgentMessage.', 'MESSAGE_ENVELOPE_REQUIRED')
    const launched = await readOrSave(() => this.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: input.agentSessionId,
      expectedRun: input.expectedRun, submissionId: input.operationId }))
    if (launched?.launch) throw new AgentMuxError('This original input was carried by its native resume launch. Inspect its original launch receipt; it will not replay through the terminal.', 'AGENT_PROMPT_LAUNCH_CARRIED')
    if (input.inputContextCapture !== undefined) {
      const captured = await resolveAgentInputContextCapture({ reference: input.inputContextCapture, agentSessionId: input.agentSessionId,
        expectedRun: input.expectedRun, operationId: input.operationId, prompt: input.prompt, ...(input.agentMuxNote === undefined ? {} : { agentMuxNote: input.agentMuxNote }) },
        () => readOrSave(() => this.readCapturedPromptProducer(input.agentSessionId, input.expectedRun, input.operationId)), context?.captureReader, signal)
      const { inputContextCapture: _reference, ...original } = input
      input = { ...original, inputContext: captured.inputContext } as AgentMuxAgentPromptInput
      authority = { ...authority, inputContextSource: 'host-capture', inputContextCaptureProof: captured.inputContextCaptureProof,
        assertCurrent: authority?.assertCurrent ?? (async () => {}) }
    }
    const originalProducer = input.authorHuman === true ? await readOrSave(() => this.readCapturedPromptProducer(input.agentSessionId, input.expectedRun, input.operationId)) : undefined
    let authorProfile: import('./author-profile.js').AgentPreparedAuthorProfile | undefined
    if (input.authorHuman === true && !context?.externalAuthor) {
      if (originalProducer !== undefined) authorProfile = originalProducer.authorProfile
      else if (input.authorProfile !== undefined) try { authorProfile = parsePreparedAuthorProfile(input.authorProfile) }
      catch { /* Optional prepared display data never gates the original human input. */ }
    }
    const imageKey = { kind: 'prompt' as const, agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId }
    const originalImages = input.inputImages === undefined ? undefined : (input.authorHuman === true ? originalProducer :
      await readOrSave(() => this.readCapturedPromptProducer(input.agentSessionId, input.expectedRun, input.operationId)))?.inputImages
    const inputImages = input.inputImages === undefined ? undefined : originalImages ?? await resolveAgentInputImages(input.inputImages, imageKey, input.prompt, this.inputResources)
    if (originalImages && !isDeepStrictEqual(originalImages.map(({ observation: _observation, ...reference }) => reference), input.inputImages)) throw new AgentMuxError(
      'The selected images differ from the original input. Its existing input and resources were retained.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    if (input.admissionIntent !== undefined) {
      // Controlled waiting does not retain this private idle-only restriction.
      // Refuse this invocation before saving rather than silently sending ordinary input.
      if (context?.nativeIdleOnly) throw new AgentMuxError('Controlled input cannot drop its original idle-only restriction.', 'INVALID_AGENT_PROMPT')
      if (context?.backgroundPriority && (input.authorHuman !== false || input.admissionIntent.kind !== 'session-conversation')) throw new AgentMuxError(
        'Priority is available only for explicit background conversation input.', 'INVALID_AGENT_PROMPT')
      this.validateControlledPrompt(input)
      const key = { kind: 'prompt' as const, agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId }
      const binding = input.admissionIntent
      const accepted = await readOrSave(async () => {
        await authority?.assertCurrent()
        const session = await this.currentStoredAgentSession(input.agentSessionId)
        const saved = await this.messageQueue.inspectInputForIntake({ key })
        if (!saved) assertAgentInputEpoch(session, input)
        const authorHuman = saved?.intent.source.kind === 'prompt' ? saved.intent.source.authorHuman : input.authorHuman
        const changedRun = !sameRun(session.run, input.expectedRun)
        const recovered = !saved && changedRun && isHumanPromptAdmission(binding.kind) &&
          input.authorHuman === true && input.inputContext === undefined
          ? originalInputResumeEnvironment(session, input.expectedRun.runId) : undefined
        if (!saved && changedRun && !recovered) throw new AgentMuxError(
          'The original input Run changed before saving.', 'STALE_AGENT_SESSION',
          JSON.stringify({ stage: 'before-save', expectedRunId: input.expectedRun.runId, currentRunId: session.run.runId }),
          { disposition: 'not_applied', confirmedInputBytes: 0 })
        const claimsAbsent = async () => {
          for (const runId of recovered?.runs ?? [key.expectedRun.runId]) {
            if (await this.inspectAgentPromptSubmission({ ...key, expectedRun: { runId } })) return false
          }
          return true
        }
        const intent: AgentInputJournalIntent = { key, admissionIntent: validateAgentPromptAdmissionIntent({ ...binding, expectedRun: input.expectedRun, ...optionalInputEpoch(input.inputEpoch) }) as AgentInputJournalIntent['admissionIntent'], execution: 'immediate',
          environment: recovered?.environment ?? this.inputSavedEnvironment(session), source: { kind: 'prompt', prompt: input.prompt,
            ...(context?.backgroundPriority ? { backgroundPriority: true as const } : {}),
            ...(authorProfile === undefined ? {} : { authorProfile }),
            ...(inputImages === undefined ? {} : { inputImages }),
            ...(input.inputContext === undefined ? {} : { inputContext: input.inputContext,
              inputContextSource: authority?.inputContextSource ?? 'caller-declared',
              ...(authority?.inputContextCaptureProof ? { inputContextCaptureProof: authority.inputContextCaptureProof } : {}),
              promptWire: saved?.intent.source.kind === 'prompt' && saved.intent.source.promptWire !== undefined
                ? saved.intent.source.promptWire : composeAgentPrompt(input.prompt, input.agentMuxNote, input.inputContext).text }),
            ...(input.agentMuxNote === undefined ? {} : { agentMuxNote: input.agentMuxNote }),
            ...(authorHuman === undefined ? {} : { authorHuman }),
            ...(saved ? saved.intent.source.kind === 'prompt' && saved.intent.source.recoveryAuthorization ? { recoveryAuthorization: saved.intent.source.recoveryAuthorization } : {}
              : input.authorHuman === true && (binding.kind === 'manual-actor' || binding.kind === 'session-conversation') &&
                input.inputContext === undefined && authority === undefined ? { recoveryAuthorization: 'local-human' as const } : {}),
            sourceChannel: normalizeMessageChannel(input.sourceChannel ?? 'api'),
            ...(input.sourceDevice === undefined ? {} : { sourceDevice: normalizeOperationDevice(input.sourceDevice) }) } }
        const savedInput = await this.messageQueue.savePromptInput(intent, claimsAbsent, signal)
        return savedInput && { saved: savedInput, authorHuman }
      })
      if (accepted) {
        const { authorHuman: _requestedAuthor, ...content } = input
        return await this.acceptInputWaiting(accepted.saved.control.ref,
          { ...content, ...(accepted.authorHuman === undefined ? {} : { authorHuman: accepted.authorHuman }) },
          { ...(authority ? { authority } : {}), committed: accepted.saved })
      }
    }
    const exactKey = { kind: 'prompt' as const, agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId }
    if (await this.messageQueue.inspectInputForIntake({ key: exactKey })) throw new AgentMuxError(
      'The original controlled input has another admission intent. An exact caller condition cannot replace it.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    await this.submitPromptInternal(input, undefined, undefined, () => {
      if ('authorAgentSessionId' in input) throw new AgentMuxError('Agent authors must use submitAgentMessage.', 'MESSAGE_ENVELOPE_REQUIRED')
    }, inputImages === undefined && authorProfile === undefined ? authority : { ...authority, ...(inputImages === undefined ? {} : { inputImages }), ...(authorProfile === undefined ? {} : { authorProfile }), assertCurrent: authority?.assertCurrent ?? (async () => {}) }, 'prompt', context?.nativeIdleOnly ? { nativeIdleOnly: true } : undefined)
  }

  async readAgentInputResource(value: AgentInputResourceRead, caller?: { agentSessionId: string; capability: string }): Promise<AgentInputResourceResult> {
    return await this.withSessionRecordRead(parseAgentInputResourceRead(value).key.agentSessionId, async () => {
      const input = parseAgentInputResourceRead(value), key = input.key
      const receipt = await this.inspectAgentInput({ key }, caller)
      const claim = receipt?.admission ?? await this.inspectAgentPromptSubmission(key)
      if (!receipt && caller) await this.authorizeAgentCaller(caller.capability, caller.agentSessionId)
      if (!receipt && caller && caller.agentSessionId !== key.agentSessionId && claim?.admission?.intent?.message?.authorAgentSessionId !== caller.agentSessionId) throw new AgentMuxError(
        'Only an original input participant can read its selected image.', 'CONTROL_PERMISSION_DENIED')
      const saved = await this.messageQueue.inspectInput({ key })
      const source = saved?.intent.source.kind === 'prompt' ? saved.intent.source : undefined
      const message = claim?.admission?.intent?.message ?? claim?.launch?.message
      const body = source?.prompt ?? message?.userContent
      const image = (source?.inputImages ?? message?.inputImages)?.[input.index]
      const unavailable = (code: string): AgentInputResourceResult => ({ ...(input.purpose ? { purpose: input.purpose } : {}), key, index: input.index, revision: input.revision, status: 'unavailable', code,
        message: 'The original selected image is unavailable. The original message and Agent remain available.' })
      if (input.purpose === 'author-avatar') {
        const profile = source?.authorHuman === true ? source.authorProfile : message?.authorHuman === true ? message.authorProfile : undefined
        const avatar = profile?.avatar
        if (!avatar || input.index !== 0 || avatar.revision !== input.revision || avatar.byteLength > input.maxBytes) return unavailable('INPUT_AUTHOR_AVATAR_UNAVAILABLE')
        try {
          const original = parsePreparedAuthorProfile(profile).avatar!
          return { purpose: 'author-avatar', key, index: input.index, revision: input.revision, status: 'available', name: 'avatar',
            mimeType: original.mimeType, byteLength: original.byteLength, width: original.width, height: original.height, dataBase64: original.dataBase64 }
        } catch { return unavailable('INPUT_AUTHOR_AVATAR_UNAVAILABLE') }
      }
      if (!image || body === undefined || image.upload.revision !== input.revision || !inputImageMatches(image, key, body)) return unavailable('INPUT_IMAGE_MEMBERSHIP_UNCONFIRMED')
      const original = await readOriginalInputImage(this.inputResources, image.upload, input.maxBytes)
      return original.status === 'available' ? { key, index: input.index, name: image.upload.name, revision: input.revision, ...original }
        : unavailable(original.code)
    })
  }

  private async readCapturedPromptProducer(agentSessionId: string, expectedRun: AgentMuxRunRef, operationId: string): Promise<AgentPromptMessageContent | undefined> {
    const key = { kind: 'prompt' as const, agentSessionId, expectedRun, submissionId: operationId }
    const claim = await this.inspectAgentPromptSubmission(key)
    if (claim) return claim.admission?.intent?.message ?? claim.launch?.message ?? {}
    const waiting = await this.messageQueue.inspectInputForIntake({ key })
    if (!waiting) return undefined
    const source = waiting.intent.source
    return source.kind === 'prompt' ? { ...(source.authorProfile === undefined ? {} : { authorProfile: source.authorProfile }), ...(source.inputImages === undefined ? {} : { inputImages: source.inputImages }), ...(source.inputContext ? { inputContext: source.inputContext } : {}),
      ...(source.inputContextSource ? { inputContextSource: source.inputContextSource } : {}),
      ...(source.inputContextCaptureProof ? { inputContextCaptureProof: source.inputContextCaptureProof } : {}) } : {}
  }

  /** Read the original Session owner's exact claim; this never prepares or dispatches input. */
  async inspectAgentPromptSubmission(key: AgentPromptInputKey): Promise<import('./types.js').AgentPromptSubmissionRecord | null> {
    return await this.withSessionRecordRead(validateAgentPromptInputKey(key).agentSessionId, async () => {
      key = validateAgentPromptInputKey(key)
      const original = await this.store.readPromptAdmission(key.agentSessionId, key.expectedRun, agentPromptInputId(key))
      if (original?.admission?.inputKey && !isDeepStrictEqual(original.admission.inputKey, key)) throw new AgentMuxError('The input key names another original producer.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      if (original?.admission?.transport === 'native' && original.nativeSource && !finalPromptNativeResult(original.nativeResult)) {
        try {
          const session = await this.store.readMetadata(key.agentSessionId)
          const result = session && promptNativeResult(original, session)
          if (result && finalPromptNativeResult(result)) {
            const next = { ...original, nativeResult: result }
            await this.store.settlePromptAdmission(original, next); return next
          }
        } catch (error) {
          this.publisher.publish({ type: 'agent-error', agentSessionId: key.agentSessionId, code: 'AGENT_NATIVE_RESULT_UNCONFIRMED',
            message: 'The original native result could not be observed or retained; its input remains readable: ' + String(error),
            evidence: { source: 'agentmux', run: { ...key.expectedRun }, observedAt: Date.now() } })
        }
      }
      return original
    })
  }

  /** Read committed schedule receipts. Native settlement and restored input stay with their original owners. */
  async readScheduledPromptHistory(request: ScheduledPromptHistoryRequest, options: { signal?: AbortSignal } = {}): Promise<ScheduledPromptHistory> {
    return await this.store.readScheduledPromptHistory(parseScheduledPromptHistoryRequest(request), options.signal)
  }

  /** Read current native activity without preparing, admitting or dispatching input. */
  async readAgentInputActivity(value: AgentPromptInputKey): Promise<import('./types.js').AgentInputActivity> {
    const key = validateAgentPromptInputKey(value)
    const unknown = (issue: string): import('./types.js').AgentInputActivity => ({
      key, state: 'unconfirmed', source: 'unconfirmed', sourceId: null, sourceNow: Date.now(), issue })
    try {
      this.requireConnected()
      await this.resolveRawAgentSession(key.agentSessionId)
      const stored = await this.registry.refresh(key.agentSessionId, key.expectedRun)
      if (!sameRun(stored.run, key.expectedRun)) return unknown('The original input Run is no longer current.')
      const run = await this.requireCurrentAgentRun(stored)
      if (run.state.type !== 'running') return unknown('The original Runtime Run is not currently running.')
      const session = this.projectSession(stored)
      if (session.pendingInteraction) return { key, state: 'active', source: 'interaction',
        sourceId: null, sourceNow: Date.now(), issue: null }
      if (subagentScopeMatches(session.nativeSubagents, session)) {
        const now = Date.now(), children = session.nativeSubagents
        if (children.sessions.some(child => child.phase === 'running' && child.state === 'working' &&
            !agentEvidenceStale(child, now))) return { key, state: 'active', source: 'native-hook',
          sourceId: children.sourceId ?? null, sourceNow: now, issue: null }
        if (children.unconfirmed || agentHasActiveSubagents(children)) return unknown('The original child activity is unsettled or unconfirmed.')
      }
      const activity = session.currentActivity
      // A Hook that reports its own activity as unknown confirms neither state; the Provider evidence below may.
      if (activity && sameRun(activity.run, key.expectedRun)) switch (activity.state) {
        case 'idle': case 'active': return { key, state: activity.state, source: 'native-hook',
          sourceId: activity.sourceId, sourceNow: Date.now(), issue: null }
        case 'unknown': break
        default: return activity satisfies never
      }
      if (nativeTargetSourceUnconfirmed(stored)) return unknown('The original native source is unconfirmed.')
      const provider = this.providers.get(session.providerId)
      const evidence = await provider.readPromptExecutionEvidence?.(await this.providerNativeContext(session, run))
      if (!evidence) return unknown('The Provider has not confirmed current native activity.')
      return { key, state: evidence.state === 'working' ? 'active' : 'idle', source: 'native-provider',
        sourceId: evidence.id, sourceNow: Date.now(), issue: null }
    } catch (error) { return unknown('Reading the original native activity failed: ' + String(error)) }
  }

  private validateControlledPrompt(input: AgentMuxAgentPromptInput): void {
    if (input.admissionIntent === undefined ||
        Object.hasOwn(input, 'afterSubmissionId') || input.execution !== 'immediate' || input.expectedCompletionId !== undefined ||
        input.expectedFutureIntent !== undefined || input.expectedInputByte !== undefined || input.preparationRetry !== undefined) throw new AgentMuxError(
      'Controlled waiting cannot change an exact, automatic or request input intent.', 'INVALID_AGENT_PROMPT')
    validateAgentPromptAdmissionIntent({ ...input.admissionIntent, expectedRun: input.expectedRun, ...optionalInputEpoch(input.inputEpoch) })
    safeId(input.operationId, 'Agent prompt operation id')
    if (typeof input.prompt !== 'string' || !input.prompt.trim() && !input.agentMuxNote?.trim()) throw new AgentMuxError('Agent prompt cannot be empty.', 'INVALID_AGENT_PROMPT')
  }

  private inputSavedEnvironment(session: Pick<AgentMuxAgentSession, 'providerId' | 'executorId' | 'nativeHandle' | 'nativeBinding'>): AgentInputSavedEnvironment {
    return { providerId: session.providerId, executorId: session.executorId,
      ...(session.nativeHandle ? { nativeHandle: structuredClone(session.nativeHandle) } : {}),
      ...(session.nativeBinding ? { nativeBinding: { source: session.nativeBinding.source, run: { ...session.nativeBinding.run } } } : {}) }
  }

  /** Discover coalesced original input keys; exact inspection owns their current facts. */
  async readAgentInputChanges(value: AgentInputChangesRead, caller?: { agentSessionId: string; capability: string }): Promise<AgentInputChangesPage> {
    return await this.withSessionRecordRead(parseAgentInputChangesRead(value).agentSessionId, async () => {
      const input = parseAgentInputChangesRead(value)
      return this.messageQueue.readInputChanges(input, async () => {
        if (caller) {
          await this.authorizeRetainedAgentCaller(caller.capability, caller.agentSessionId)
          if (caller.agentSessionId !== input.agentSessionId) throw new AgentMuxError('Input change reading belongs to its exact recipient.', 'CONTROL_PERMISSION_DENIED')
        }
      })
    })
  }

  private closeoutLanePending(agentSessionId: string, expectedRun: AgentMuxRunRef): boolean {
    const lane = this.agentInputLanes.get(agentSessionId)
    return Boolean(lane?.pending.size || lane?.renderObservations.size || this.rawInputAdmissions.has(expectedRun.runId))
  }

  /** Capture the original Core input cut for this exact Run's later Stop admission. */
  async readAgentCloseoutInput(agentSessionId: string, expectedRun: AgentMuxRunRef, completedSourceMessageId: string): Promise<AgentCloseoutInput> {
    const cut = await this.messageQueue.readCloseoutInputCut(agentSessionId)
    const { session, observation } = await this.statusAgent(agentSessionId)
    if (!sameRun(session.run, expectedRun) || observation.process !== 'running' || observation.stale) return { state: 'unknown' }
    if (session.pendingInteraction || this.closeoutLanePending(agentSessionId, expectedRun) ||
        await this.messageQueue.hasPendingNotification(agentSessionId, completedSourceMessageId)) return { state: 'pending' }
    if (observation.semantic === 'active' || observation.semantic === 'awaiting-input') return { state: 'pending' }
    if (observation.semantic !== 'idle' || observation.readiness !== 'ready') return { state: 'unknown' }
    let afterSourceMessageId: string | undefined
    do {
      const page = await this.listDispatches({ participantSessionId: agentSessionId, limit: 100,
        ...(afterSourceMessageId ? { afterSourceMessageId } : {}) })
      if (page.dispatches.some(dispatch => dispatch.sourceMessageId !== completedSourceMessageId && dispatch.originAwaits)) return { state: 'other-work' }
      afterSourceMessageId = page.nextSourceMessageId ?? undefined
    } while (afterSourceMessageId)
    let cursor: string | undefined
    do {
      const page = await this.messageQueue.readInputMailbox({ agentSessionId, limit: 100, ...(cursor ? { cursor } : {}) })
      for (const item of page.items) {
        const key = item.kind === 'controlled' ? item.intent.key : item.key
        if (!sameRun(key.expectedRun, expectedRun)) continue
        const receipt = item.kind === 'controlled' ? await this.inspectAgentInput({ key }) : undefined
        if (item.kind === 'controlled' && (!receipt || receipt.status === 'unknown')) return { state: 'unknown' }
        if (receipt?.status === 'waiting' || receipt?.status === 'stopped') return { state: 'pending' }
      }
      cursor = page.continuation(page.items.length) ?? undefined
    } while (cursor)
    return { state: 'clear', proof: { agentSessionId, expectedRun: { ...expectedRun }, sourceMessageId: completedSourceMessageId, cut } }
  }

  /** Read original journal membership; this never creates waiting, prepares or dispatches input. */
  async readAgentInputMailbox(value: AgentInputMailboxRead, caller?: { agentSessionId: string; capability: string }): Promise<AgentInputMailboxPage> {
    return await this.withSessionRecordRead(parseAgentInputMailboxRead(value).agentSessionId, async () => {
      const input = parseAgentInputMailboxRead(value)
      if (caller) {
        await this.authorizeRetainedAgentCaller(caller.capability, caller.agentSessionId)
        if (caller.agentSessionId !== input.agentSessionId) throw new AgentMuxError('Input mailbox reading belongs to its exact recipient.', 'CONTROL_PERMISSION_DENIED')
      }
      const page = await this.messageQueue.readInputMailbox(input)
      if (!page.cut.throughSequence && !await this.store.readHistorySource(input.agentSessionId)) throw new AgentMuxError('The exact input recipient is unknown. No Session was created or input changed.', 'UNKNOWN_AGENT_SESSION')
      const result: AgentInputMailboxPage = { agentSessionId: input.agentSessionId, queueId: this.messageQueue.queueId,
        cut: page.cut, budgetBytes: input.maxBytes ?? 64 * 1024, items: [], nextCursor: null,
        coverage: { kind: 'recorded-inputs', unrecorded: 'unconfirmed' } }
      const entries: import('./json-read-fragments.js').JsonReadEntry<AgentInputMailboxItem>[] = []
      const fits = (entry: typeof entries[number], nextCursor: string | null) =>
        Buffer.byteLength(JSON.stringify({ ...result, items: [...entries, entry], nextCursor })) <= result.budgetBytes - 1024
      let index = 0, offset = page.offset
      for (const original of page.items) {
        const { sequence, recordedAt } = original
        let item: AgentInputMailboxItem
        if (original.kind === 'submission') {
          let record: import('./types.js').AgentPromptSubmissionRecord | null = null, failure: ReturnType<typeof deliveryFailure> | undefined
          try { record = await this.inspectAgentPromptSubmission(original.key); if (!record) throw new AgentMuxError('The original accepted admission is unavailable.', 'AGENT_INPUT_READ_UNCONFIRMED') }
          catch (error) { failure = deliveryFailure(error) }
          const observation=await this.messageQueue.readMoteInputObservation(moteInputObservationId({kind:'prompt',key:original.key})).catch(()=>null)
          item = { kind: 'submission', sequence, recordedAt, key: original.key, record, ...(observation ? {moteObservationId:observation.id} : {}), ...(failure ? { failure } : {}) }
        } else {
          let receipt: AgentInputSubmissionReceipt | null = null, failure: ReturnType<typeof deliveryFailure> | undefined
          try { receipt = await this.inspectAgentInput({ key: original.intent.key }); if (!receipt) throw new AgentMuxError('The original input receipt is unavailable.', 'AGENT_INPUT_READ_UNCONFIRMED') }
          catch (error) { failure = deliveryFailure(error) }
          const { environment: _environment, ...intent } = original.intent
          item = { kind: 'controlled', sequence, recordedAt, intent, ...(original.message ? { message: original.message,
            ...(original.sourceChannel ? { sourceChannel: original.sourceChannel } : {}), ...(original.sourceDevice ? { sourceDevice: original.sourceDevice } : {}) } : {}),
            receipt, ...(failure ? { failure } : {}) }
        }
        const bytes = Buffer.from(JSON.stringify(item)), digest = createHash('sha256').update(bytes).digest('hex')
        if (offset && (index !== 0 || page.digest !== digest || offset >= bytes.length)) throw new AgentMuxError('The original input observation changed during fragmentation. Retain its claim and retry this read.', 'AGENT_INPUT_READ_CHANGED')
        const next = page.continuation(index + 1)
        if (!offset && fits({ kind: 'item', item }, next)) { entries.push({ kind: 'item', item }); index++; continue }
        const key = item.kind === 'controlled' ? item.intent.key : item.key
        const fragment = (length: number) => ({ kind: 'fragment' as const, itemId: agentInputJournalKey(key), encoding: 'json-utf8-base64' as const,
          sha256: digest, offsetBytes: offset, totalBytes: bytes.length, dataBase64: bytes.subarray(offset, offset + length).toString('base64') })
        let low = 0, high = bytes.length - offset
        while (low < high) {
          const middle = Math.ceil((low + high) / 2), complete = offset + middle === bytes.length
          if (fits(fragment(middle), complete ? next : page.continuation(index, offset + middle, digest))) low = middle
          else high = middle - 1
        }
        if (low) {
          entries.push(fragment(low)); offset += low
          if (offset === bytes.length) { index++; offset = 0 }
        }
        break
      }
      result.items = entries; result.nextCursor = page.continuation(index, offset, offset ? page.digest ?? (entries.at(-1)?.kind === 'fragment' ? (entries.at(-1) as Extract<typeof entries[number], { kind: 'fragment' }>).sha256 : undefined) : undefined)
      if (page.items.length && !entries.length || Buffer.byteLength(JSON.stringify(result)) > result.budgetBytes - 1024) throw new AgentMuxError('The mailbox continuation cannot fit this read budget. Increase maxBytes; the original input is retained.', 'AGENT_INPUT_READ_BUDGET')
      return result
    })
  }

  /** Journal visibility cannot revoke an already accepted input or turn its side effect into failure. */
  private async recordAcceptedInput(key: AgentPromptInputKey, at: number): Promise<void> {
    try {
      await this.messageQueue.recordInputSubmission(key, at)
      this.publisher.publish({ type: 'agent-input-recorded', agentSessionId: key.agentSessionId })
    } catch (error) {
      this.publisher.publish({ type: 'agent-error', agentSessionId: key.agentSessionId, code: 'AGENT_INPUT_RECORDING_UNCONFIRMED', evidence: { source: 'agentmux', observedAt: Date.now(), run: { ...key.expectedRun } },
        message: `The original input claim is retained; mailbox recording is unconfirmed: ${error instanceof Error ? error.message : String(error)}` })
    }
  }

  /** Same original journal/key selector. Inspect never constructs a new waiting generation. */
  async inspectAgentInput(selector: AgentInputSelector, caller?: { agentSessionId: string; capability: string }): Promise<AgentInputSubmissionReceipt | null> {
    const observed = await this.messageQueue.observeInput(selector)
    if (!observed) return null
    const { entry: saved, persistence, restorationHeld } = observed
    return await this.withSessionRecordRead(saved.intent.key.agentSessionId, async () => {
      if (caller) {
        if (caller.agentSessionId === saved.intent.key.agentSessionId) await this.authorizeAgentCaller(caller.capability, caller.agentSessionId)
        else await this.assertInputWaitingAuthor(saved.intent, caller)
      }
      const admission = await this.inspectAgentPromptSubmission(agentInputDeliveryKey(saved.control))
      const status = agentInputSubmissionStatus(saved.control, admission)
      const owned = this.inputWaitingContexts.has(agentInputJournalKey(saved.intent.key))
      const observation = restorationHeld || saved.control.state !== 'enabled' || admission ? 'closed' : owned ? 'owned' : 'rejoin-needed'
      const continuation = persistence === 'confirmed' && !restorationHeld && !admission && !owned
        ? observation === 'rejoin-needed' ? 'rejoin-wait' : saved.control.handoff ? 'continue-handoff' : undefined
        : undefined
      const receipt: AgentInputSubmissionReceipt = { key: saved.intent.key, ref: saved.control.ref, control: saved.control,
        persistence, status, admission, observation, ...(continuation === undefined ? {} : { continuation }),
        ...(saved.intent.source.kind === 'message' ? { originalControlOperationId: saved.intent.source.originalControlOperationId } : {}) }
      try {
        const observation = await this.messageQueue.readMoteInputObservation(moteInputObservationId({kind:'prompt',key:saved.intent.key}))
        return observation ? {...receipt,moteObservationId:observation.id} : receipt
      } catch { return receipt } // Original input receipt remains authoritative if supplementary observation is unavailable.
    })
  }

  /** Materialize the original journal into the existing captured source, never another input owner. */
  private async syncInputConversation(agentSessionId: string, signal?: AbortSignal): Promise<import('./agent-input-conversation.js').AgentInputJournalCut> {
    const previous = this.inputConversationTails.get(agentSessionId)
    const work = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      signal?.throwIfAborted()
      let position = await this.store.readInputConversationProjection(agentSessionId)
      if (!this.inputConversationRecovered.has(agentSessionId)) {
        for (;;) {
          for (const pending of position.pending) {
            signal?.throwIfAborted()
            const saved = await this.messageQueue.inspectInput({ key: pending.key })
            const original = (await this.readCurrentCapturedRecord(agentSessionId, pending.recordId))?.item
            if (!saved || !original?.inputOrigin) throw new AgentMuxError('An original pending input projection is unavailable.', 'AGENT_INPUT_READ_UNCONFIRMED')
            await this.writeInputConversation(saved, original.createdAt, original.inputOrigin)
          }
          if (!position.next) break
          position = await this.store.readInputConversationProjection(agentSessionId, position.next)
        }
        this.inputConversationRecovered.add(agentSessionId)
      }
      let cut = position.cut ?? undefined
      for (;;) {
        signal?.throwIfAborted()
        const page = await this.messageQueue.readConversationInputPage(agentSessionId, cut)
        for (const saved of page.items) {
          signal?.throwIfAborted()
          await this.writeInputConversation(saved, saved.recordedAt, { ...page.cut, sequence: saved.sequence })
        }
        if (page.cut.sequence > 0 && (!cut || !isDeepStrictEqual(cut, page.cut))) await this.store.recordInputConversationProjection(agentSessionId, page.cut)
        cut = page.cut
        if (!page.more) return cut
      }
    })
    this.inputConversationTails.set(agentSessionId, work)
    try { return await work }
    finally { if (this.inputConversationTails.get(agentSessionId) === work) this.inputConversationTails.delete(agentSessionId) }
  }

  private async writeInputConversation(saved: AgentInputJournalEntry, recordedAt: number, inputOrigin: import('./agent-input-conversation.js').AgentInputJournalCut): Promise<void> {
    await this.serializeInputConversationWrite(agentInputJournalKey(saved.intent.key), () => this.writeInputConversationRecord(saved, recordedAt, inputOrigin))
  }

  private async serializeInputConversationWrite<T>(id: string, execute: () => Promise<T>): Promise<T> {
    const previous = this.inputConversationWrites.get(id)
    const work = (previous?.catch(() => {}) ?? Promise.resolve()).then(execute)
    this.inputConversationWrites.set(id, work.then(() => {}, () => {}))
    const tail = this.inputConversationWrites.get(id)
    try { return await work }
    finally { if (this.inputConversationWrites.get(id) === tail) this.inputConversationWrites.delete(id) }
  }

  private async writeInputConversationRecord(saved: AgentInputJournalEntry, recordedAt: number, inputOrigin: import('./agent-input-conversation.js').AgentInputJournalCut): Promise<void> {
    const source = saved.intent.source, key = saved.intent.key
    let body: string, author: Pick<AgentTimelineItem, 'authorHuman' | 'authorExternal' | 'sourceChannel' | 'sourceDevice'>, recordId: string
    if (source.kind === 'prompt' && source.authorHuman === true && key.kind === 'prompt') {
      body = source.prompt; recordId = `prompt:${key.submissionId}`
      author = { authorHuman: true, ...(source.sourceChannel ? { sourceChannel: source.sourceChannel } : {}), ...(source.sourceDevice ? { sourceDevice: source.sourceDevice } : {}) }
    } else if (source.kind === 'message' && key.kind === 'message') {
      const message = await this.messageQueue.readByOperationId(source.originalControlOperationId)
      if (!message) throw new AgentMuxError('The original input message is unavailable.', 'AGENT_INPUT_READ_UNCONFIRMED')
      if (message.envelope.sender.kind !== 'external') return
      if (message.envelope.messageId !== key.messageId || message.envelope.recipientSessionId !== key.agentSessionId || message.envelope.recipientRunId !== key.expectedRun.runId)
        throw new AgentMuxError('The original external input journal does not match its message.', 'EXTERNAL_RECORD_CONFLICT')
      body = message.envelope.body; recordId = externalConversationRecordId(message.envelope.sender)
      author = { authorExternal: externalConversationAuthor(message.envelope.sender), ...(message.sourceChannel ? { sourceChannel: message.sourceChannel } : {}) }
    } else return
    const write = async () => {
      const receipt = await this.inspectAgentInput({ key })
      if (!receipt) throw new AgentMuxError('The original saved input observation is unavailable.', 'AGENT_INPUT_READ_UNCONFIRMED')
      const original = (await this.readCurrentCapturedRecord(key.agentSessionId, recordId))?.item
      if (original && (original.content !== body ||
        (author.authorExternal ? !original.authorExternal || !isDeepStrictEqual(externalConversationAuthor(original.authorExternal), author.authorExternal) : original.authorHuman !== true) ||
        (original.inputRef ? !isDeepStrictEqual(original.inputRef, key) : !author.authorExternal) ||
        original.inputOrigin && !isDeepStrictEqual(original.inputOrigin, inputOrigin))) throw new AgentMuxError(
        'The saved input conflicts with its original public conversation record.', 'AGENT_TIMELINE_ID_CONFLICT')
      const session = await this.historyDescriptor(key.agentSessionId), at = Math.max(Date.now(), original?.updatedAt ?? recordedAt)
      const item: AgentTimelineItem = { ...original, id: recordId, agentSessionId: key.agentSessionId, kind: 'user_message', source: 'user', status: 'recorded',
        createdAt: original?.createdAt ?? recordedAt, updatedAt: at, title: original?.title ?? (author.authorExternal ? 'External message' : 'User input'), content: body,
        publicContent: 'confirmed', ...author, inputRef: key, inputOrigin,
        inputSubmission: { status: receipt.status, observation: receipt.observation },
        ...(source.kind === 'prompt' && source.authorProfile ? { authorProfile: publicAuthorProfile(source.authorProfile) } : {}),
        ...(source.kind === 'prompt' && source.inputImages !== undefined ? { inputImages: source.inputImages } : {}),
        ...(source.kind === 'prompt' && source.inputContext ? { inputContext: source.inputContext, inputContextSource: source.inputContextSource,
          ...(source.inputContextCaptureProof ? { inputContextCaptureProof: source.inputContextCaptureProof } : {}) } : {}) }
      if (original) {
        const { createdAt: _originalCreatedAt, updatedAt: _originalUpdatedAt, ...originalFacts } = original
        const { createdAt: _createdAt, updatedAt: _updatedAt, ...nextFacts } = item
        if (isDeepStrictEqual(originalFacts, nextFacts)) return
      }
      await this.persistAndPublishTimeline({ type: 'upsert', agentSessionId: key.agentSessionId, item },
        { source: 'user', observedAt: at, run: key.expectedRun }, session.hostId)
    }
    if (author.authorExternal) await this.serializeInputConversationWrite(JSON.stringify(['external-record', key.agentSessionId]), write)
    else await write()
  }

  private async publishInputReceipt(receipt: AgentInputSubmissionReceipt): Promise<void> {
    this.publisher.publish({ type: 'agent-input', receipt })
    try {
      const saved = await this.messageQueue.inspectInput({ key: receipt.key })
      if (saved && (saved.intent.source.kind === 'message' || saved.intent.source.authorHuman === true)) {
        // Current intake never waits for old membership projection. The reader
        // alone advances the recovery cursor after every preceding row is read.
        const cut = await this.messageQueue.readConversationInputCut(receipt.key.agentSessionId)
        await this.writeInputConversation(saved, saved.recordedAt, { ...cut, sequence: saved.sequence })
      }
    } catch (error) { this.publishInputConversationFailure(receipt.key, error) }
  }

  private publishInputConversationFailure(key: AgentPromptInputKey, error: unknown): void {
    const invalidate = () => this.inputConversationRecovered.delete(key.agentSessionId)
    invalidate()
    const recovering = this.inputConversationTails.get(key.agentSessionId)
    if (recovering) void recovering.then(invalidate, invalidate)
    this.publisher.publish({ type: 'agent-error', agentSessionId: key.agentSessionId, code: 'AGENT_INPUT_CONVERSATION_UNCONFIRMED',
      message: error instanceof Error ? error.message : String(error), failure: deliveryFailure(error),
      evidence: { source: 'agentmux', observedAt: Date.now(), run: key.expectedRun } })
  }

  private async assertInputWaitingAuthor(intent: AgentInputJournalIntent, caller?: { agentSessionId: string; capability: string }): Promise<void> {
    if (intent.source.kind === 'prompt') {
      if (caller) throw new AgentMuxError('An Agent cannot take ownership of a local prompt producer.', 'MESSAGE_SENDER_MISMATCH')
      return
    }
    const original = await this.messageQueue.readByOperationId(intent.source.originalControlOperationId)
    if (!original || original.envelope.messageId !== intent.source.messageId) throw new AgentMuxError('Original input author is unconfirmed.', 'AGENT_INPUT_NOT_FOUND')
    const sender = original.envelope.sender
    if (sender.kind === 'human') {
      if (caller) throw new AgentMuxError('An Agent cannot acquire the local original input author.', 'MESSAGE_SENDER_MISMATCH')
      return
    }
    if (sender.kind === 'external') {
      if (caller) throw new AgentMuxError('An Agent cannot acquire an external input author.', 'MESSAGE_SENDER_MISMATCH')
      return
    }
    if (!caller) throw new AgentMuxError('The original Agent author needs its current capability.', 'AGENT_CAPABILITY_INVALID')
    const authorized = await this.authorizeAgentCaller(caller.capability, caller.agentSessionId)
    if (authorized.agentSessionId !== sender.agentSessionId || original.envelope.senderSessionId !== authorized.agentSessionId) {
      throw new AgentMuxError('Input control belongs to its original Agent author.', 'MESSAGE_SENDER_MISMATCH')
    }
    // Reading/stopping the immutable original input does not address today's
    // recipient Run. Rejoining still verifies the original envelope/Run before
    // creating an observer, and dispatch retains its fresh author CAS.
  }

  async stopAgentInputWaiting(input: { ref: AgentInputWaitRef; cancelOperationId: string; caller?: { agentSessionId: string; capability: string } }): Promise<AgentInputWaitStopReceipt> {
    const ref = validateAgentInputWaitRef(input.ref), saved = await this.messageQueue.inspectInput({ key: ref.key })
    if (!saved) throw new AgentMuxError('The original input has no controlled waiting contract.', 'AGENT_INPUT_NOT_FOUND')
    // A trusted local SDK/Host may stop observation without impersonating its
    // Agent author. Managed callers still prove the original author capability.
    if (input.caller) await this.assertInputWaitingAuthor(saved.intent, input.caller)
    const admission = await this.inspectAgentPromptSubmission(agentInputDeliveryKey(saved.control))
    const status = agentInputSubmissionStatus(saved.control, admission)
    const settled = status === 'admitted' || status === 'terminal-confirmed' || status === 'launch-carried' || status === 'not-applied'
    const receipt = await this.messageQueue.stopInputWaiting(ref, input.cancelOperationId, Boolean(settled), admission !== null)
    const waiting = this.inputWaitingContexts.get(agentInputJournalKey(ref.key))
    if (waiting && isDeepStrictEqual(waiting.ref, ref) && receipt.outcome !== 'stale-generation') {
      waiting.controller.abort()
      this.inputWaitingContexts.delete(agentInputJournalKey(ref.key))
    }
    const projection = await this.inspectAgentInput({ key: ref.key })
    if (projection) await this.publishInputReceipt(projection)
    return receipt
  }

  /** Continue an original external request as its recipient, never as its author. */
  private async inputRecipientContinuation(intent: AgentInputJournalIntent, caller?: { agentSessionId: string; capability: string }): Promise<(() => Promise<void>) | undefined> {
    if (!caller || intent.source.kind !== 'message' || caller.agentSessionId !== intent.key.agentSessionId) return undefined
    const original = await this.messageQueue.readByOperationId(intent.source.originalControlOperationId)
    if (original?.envelope.sender.kind !== 'external') return undefined
    const envelope = original.envelope
    if (intent.key.kind !== 'message' || envelope.messageId !== intent.key.messageId || envelope.messageId !== intent.source.messageId ||
        envelope.recipientSessionId !== intent.key.agentSessionId || envelope.recipientRunId !== intent.key.expectedRun.runId) {
      throw new AgentMuxError('The original external request does not match this recipient input.', 'AGENT_INPUT_NOT_FOUND')
    }
    const assertCurrent = async () => {
      const recipient = await this.authorizeAgentCaller(caller.capability, caller.agentSessionId)
      if (!sameRun(recipient.run, intent.key.expectedRun) && !this.canResumeInput(intent, recipient, true)) throw new AgentMuxError(
        'Recipient continuation requires the original Run or its confirmed semantic recovery. Retain and inspect the original input.', 'STALE_AGENT_SESSION')
    }
    await assertCurrent()
    return assertCurrent
  }

  async rejoinAgentInputWaiting(input: { ref: AgentInputWaitRef; scope?: 'wake-only'; caller?: { agentSessionId: string; capability: string } }, context?: AgentInputCallContext): Promise<AgentInputSubmissionReceipt> {
    context?.requestSignal?.throwIfAborted()
    if (input.scope !== undefined && input.scope !== 'wake-only') throw new AgentMuxError('Unknown original input continuation scope.', 'INVALID_AGENT_INPUT_CONTROL')
    const ref = validateAgentInputWaitRef(input.ref), saved = await this.messageQueue.inspectInput({ key: ref.key })
    if (!saved) throw new AgentMuxError('The original input has no controlled waiting contract.', 'AGENT_INPUT_NOT_FOUND')
    const recipientContinuation = await this.inputRecipientContinuation(saved.intent, input.caller)
    if (!recipientContinuation) await this.assertInputWaitingAuthor(saved.intent, input.caller)
    if (!isDeepStrictEqual(ref, saved.control.ref)) return (await this.inspectAgentInput({ key: ref.key }))!
    const prior = await this.inspectAgentPromptSubmission(agentInputDeliveryKey(saved.control))
    const refused = prior && agentInputSubmissionStatus(saved.control, prior) === 'not-applied'
    if (input.scope === 'wake-only' && (refused || saved.control.state === 'stopped-before-dispatch')) return (await this.inspectAgentInput({ key: ref.key }))!
    const continueGate = !prior && saved.control.state === 'dispatch-authorized' && saved.control.handoff !== undefined
    if ((prior || saved.control.state === 'dispatch-authorized' && !continueGate) && !refused) {
      if (prior?.admission?.transport === 'launch' && prior.admission.launch.outcome === 'launch-carried') await this.recordLaunchMessageDelivery(prior.admission.inputKey!)
      return (await this.inspectAgentInput({ key: ref.key }))!
    }
    const prompt = await this.inputWaitingPrompt(saved.intent, input.caller, context)
    const active = this.inputWaitingContexts.get(agentInputJournalKey(ref.key))
    if (active?.active && isDeepStrictEqual(active.ref, ref)) return (await this.inspectAgentInput({ key: ref.key }))!
    const next = refused ? await this.messageQueue.retryInputWaiting(ref, async (key, gateId) => {
      await recipientContinuation?.()
      await prompt.authority?.assertCurrent()
      await context?.assertCurrent?.()
      const original = await this.inspectAgentPromptSubmission(key)
      return original?.admission?.inputDispatch?.gateId === gateId &&
        isDeepStrictEqual(original.admission.inputDispatch.ref, ref) && agentInputSubmissionStatus(saved.control, original) === 'not-applied'
    }) : continueGate ? ref : await this.messageQueue.reenableInputWaiting(ref, recipientContinuation ? 'recipient-continue' : 'author-reenable')
    const previous = this.inputWaitingContexts.get(agentInputJournalKey(ref.key))
    if (previous && isDeepStrictEqual(previous.ref, ref)) previous.controller.abort()
    const authority = this.inputCallAuthority(prompt.authority, context)
    const waitingAuthority = recipientContinuation ? { ...authority, assertCurrent: async () => {
      await recipientContinuation()
      await authority?.assertCurrent()
    } } : authority
    return await this.acceptInputWaiting(next, prompt.input, {
      ...(prompt.authorAgentSessionId ? { authorAgentSessionId: prompt.authorAgentSessionId } : {}),
      ...(waitingAuthority ? { authority: waitingAuthority } : {}),
      messageContinuation: Boolean(recipientContinuation || authority?.externalAuthor || prompt.localHumanMessage),
      continueGate
    })
  }

  private async inputWaitingPrompt(intent: AgentInputJournalIntent, caller?: { agentSessionId: string; capability: string }, context?: AgentInputCallContext): Promise<{
    input: AgentMuxAgentPromptInput; authorAgentSessionId?: string; authority?: import('./prompt-submission.js').AgentPromptInputAuthority; localHumanMessage?: true
  }> {
    const source = intent.source
    if (source.kind === 'prompt') {
      const { kind: _producer, promptWire: _wire, recoveryAuthorization: _recovery, inputContextSource, inputContextCaptureProof, inputImages, authorProfile, ...content } = source
      return { input: { ...content, agentSessionId: intent.key.agentSessionId, expectedRun: intent.key.expectedRun,
        operationId: agentPromptInputId(intent.key), ...optionalInputEpoch(intent.admissionIntent.inputEpoch), admissionIntent: (() => { const { expectedRun: _run, inputEpoch: _epoch, ...target } = intent.admissionIntent; return target })(), execution: 'immediate' },
        ...((inputContextSource || inputImages !== undefined || authorProfile !== undefined) ? { authority: { ...(inputContextSource ? { inputContextSource } : {}), ...(inputContextCaptureProof ? { inputContextCaptureProof } : {}), ...(inputImages === undefined ? {} : { inputImages }), ...(authorProfile === undefined ? {} : { authorProfile }), assertCurrent: async () => {} } } : {}) }
    }
    const original = await this.messageQueue.readByOperationId(source.originalControlOperationId)
    if (!original) throw new AgentMuxError('Original message input is unknown.', 'AGENT_INPUT_NOT_FOUND')
    const envelope = original.envelope
    let authority: import('./prompt-submission.js').AgentPromptInputAuthority | undefined
    if (envelope.sender.kind === 'agent-session') {
      if (!caller) throw new AgentMuxError('The original Agent author needs its current capability.', 'AGENT_CAPABILITY_INVALID')
      const author = { capability: caller.capability, callerAgentSessionId: caller.agentSessionId, senderAgentSessionId: envelope.sender.agentSessionId,
        senderSessionId: envelope.senderSessionId, senderRunId: envelope.senderRunId, recipientSessionId: envelope.recipientSessionId, recipientRunId: envelope.recipientRunId }
      authority = await this.messageInputAuthority(author)
    }
    if (envelope.sender.kind === 'external') authority = await this.externalMessageAuthority(envelope, context, intent.admissionIntent)
    return { input: { agentSessionId: intent.key.agentSessionId, expectedRun: intent.key.expectedRun, operationId: agentPromptInputId(intent.key), ...optionalInputEpoch(intent.admissionIntent.inputEpoch),
      prompt: source.representation === undefined && envelope.channelQuote ? source.promptWire! : renderAgentMuxMessageEnvelope(envelope), admissionIntent: (() => { const { expectedRun: _run, inputEpoch: _epoch, ...target } = intent.admissionIntent; return target })(), execution: 'immediate',
      ...(original.sourceChannel ? { sourceChannel: original.sourceChannel } : {}), ...(original.sourceDevice ? { sourceDevice: original.sourceDevice } : {}) },
      ...(envelope.sender.kind === 'agent-session' ? { authorAgentSessionId: envelope.sender.agentSessionId } : {}), ...(authority ? { authority } : {}),
      ...(envelope.sender.kind === 'human' && intent.admissionIntent.kind === 'manual-actor' ? { localHumanMessage: true as const } : {}) }
  }

  /** Only an executing Host's current author owner can admit external input. Persisted attribution is not a grant. */
  private async externalMessageAuthority(envelope: AgentMuxMessageEnvelope, context?: AgentInputCallContext, admissionIntent?: AgentPromptAdmissionIntent): Promise<import('./prompt-submission.js').AgentPromptInputAuthority> {
    const host = context?.externalAuthor, sender = envelope.sender
    if (sender.kind !== 'external' || !envelope.recipientSessionId || !envelope.recipientRunId || !host || typeof host.assertCurrent !== 'function' || !isDeepStrictEqual(parseAgentExternalMessageAuthor(host.identity), sender)) throw new AgentMuxError('External input requires its exact current Host author owner.', 'EXTERNAL_AUTHOR_REQUIRED')
    const identity = structuredClone(sender), check = host.assertCurrent.bind(host)
    const intent = { agentSessionId: envelope.recipientSessionId!, expectedRun: { runId: envelope.recipientRunId! }, operationId: envelope.operationId, messageId: envelope.messageId, body: envelope.body, ...(envelope.channelQuote === undefined ? {} : { channelQuote: structuredClone(envelope.channelQuote) }), ...(admissionIntent === undefined ? {} : { admissionIntent: structuredClone(admissionIntent) }) }
    const assertCurrent = async () => { await check(structuredClone(intent)) }
    await assertCurrent()
    return { externalAuthor: identity, assertCurrent }
  }

  private inputCallAuthority(authority?: import('./prompt-submission.js').AgentPromptInputAuthority,
    context?: AgentInputCallContext): import('./prompt-submission.js').AgentPromptInputAuthority | undefined {
    const assertCurrent = context?.assertCurrent
    const retain = context?.retainAcceptedInputAuthority
    const focusTask = context?.focusTask ?? authority?.focusTask
    const inputContextSource = authority?.inputContextSource ?? (context?.inputContextSource === undefined ? undefined : parseBrowserInputContextSource(context.inputContextSource))
    if (!assertCurrent && !retain && inputContextSource === undefined && focusTask === undefined) return authority
    return { ...authority, assertCurrent: async () => {
      await authority?.assertCurrent()
      await assertCurrent?.()
    }, ...(retain ? { retainForAcceptedInput: async (key: import('./agent-prompt-condition.js').AgentPromptInputKey) => {
      const accepted = await retain(key)
      return { assertCurrent: async () => { await authority?.assertCurrent(); await accepted.assertCurrent() }, release: accepted.release }
    } } : {}), ...(inputContextSource === undefined ? {} : { inputContextSource }), ...(focusTask === undefined ? {} : { focusTask }) }
  }

  private isRetainedHumanInput(intent: AgentInputJournalIntent): boolean {
    return intent.source.kind === 'prompt' && intent.source.authorHuman === true &&
      isHumanPromptAdmission(intent.admissionIntent.kind) && intent.source.inputContext === undefined
  }

  /** Reconstitute accepted human waiting, never persisted foreign credentials or a new input. */
  private restoreInputWaiting(): Promise<void> {
    if (this.inputWaitingDisposed || this.inputWaitingRestored) return Promise.resolve()
    if (this.inputWaitingRestore) return this.inputWaitingRestore
    if (this.inputWaitingRestoreRetry) return Promise.resolve()
    let storageError: unknown
    const work = Promise.resolve().then(async () => {
      let complete = true
      for (;;) {
        const page = await this.messageQueue.readRestorablePromptInputs(this.inputWaitingRestoreAfter)
        for (const saved of page) {
          if (this.inputWaitingDisposed) return
          this.inputWaitingRestoreAfter = saved.sequence
          if (!isRestorableLocalPromptInput(saved.intent)) continue
          try {
            const prompt = await this.inputWaitingPrompt(saved.intent)
            await this.retainOriginalInputWait(saved.control.ref, prompt.input,
              { ...(prompt.authority ? { authority: prompt.authority } : {}), committed: saved })
          } catch (error) {
            complete = false
            this.publisher.publish({ type: 'agent-error', agentSessionId: saved.intent.key.agentSessionId, code: 'AGENT_INPUT_WAIT_RECOVERY_UNCONFIRMED',
              message: `The saved input is retained; its waiting recovery is unconfirmed. Reconnect or rejoin this original input. ${error instanceof Error ? error.message : String(error)}`,
              failure: deliveryFailure(error), evidence: { source: 'agentmux', observedAt: Date.now(), run: saved.intent.key.expectedRun } })
          }
        }
        if (!page.length) break
      }
      this.inputWaitingRestored = complete
    }).catch(error => {
      storageError = error
      this.publisher.publish({ type: 'agent-error', code: 'AGENT_INPUT_WAIT_RECOVERY_UNCONFIRMED',
        message: `Saved inputs are retained; waiting recovery is unconfirmed. Reconnect or rejoin the original input. ${error instanceof Error ? error.message : String(error)}`,
        failure: deliveryFailure(error), evidence: { source: 'agentmux', observedAt: Date.now() } })
    }).finally(() => {
      if (this.inputWaitingRestore === work) this.inputWaitingRestore = undefined
      const delay = inputStorageRetryDelay(storageError, this.inputWaitingRestoreRetries)
      if (delay !== undefined && !this.inputWaitingDisposed) {
        this.inputWaitingRestoreRetries++
        this.inputWaitingRestoreRetry = setTimeout(() => {
          this.inputWaitingRestoreRetry = undefined
          void this.restoreInputWaiting()
        }, delay).unref()
      } else {
        this.inputWaitingRestoreRetries = 0
      }
    })
    this.inputWaitingRestore = work
    return work
  }

  /** Only changes relevant to this Session's input target reawaken its queue. */
  private inputWaitingTarget(session: AgentMuxAgentSession): string {
    const { run, nativeSourceObservation, continuity } = session
    const frontend = this.terminalFrontendWatches.get(session.agentSessionId)?.frontend
    return JSON.stringify([run, session.providerId, session.executorId, session.nativeHandle, session.nativeBinding?.source, session.nativeBinding?.run,
      continuity && [continuity.operationId, continuity.kind, continuity.previousRun, continuity.newRun, continuity.nativeTarget],
      currentNativeMainHook(session) !== undefined,
      nativeSourceObservation && sameRun(nativeSourceObservation.run, run) ? nativeSourceObservation.state : null,
      frontend && sameRun(frontend.run, run) ? [frontend.initialization?.phase, frontend.initialization?.blocker?.state,
        frontend.initialization?.blocker?.reason] : null,
      this.acp.hasBinding(session.agentSessionId, run)])
  }

  private clearInputStartupRead(recipient: string): void {
    this.inputStartupReads.get(recipient)?.controller.abort()
    this.inputStartupReads.delete(recipient)
  }

  private observeWaitingInputStartup(context: InputWaitingContext, session: AgentMuxAgentSession,
    intent: AgentInputJournalIntent['admissionIntent'], waiting: import('./agent-input-wait.js').AgentInputWaitReason): void {
    const recipient = session.agentSessionId
    if (context.controller.signal.aborted) return
    const target = this.inputWaitingTarget(session)
    let read = this.inputStartupReads.get(recipient)
    if (read?.target !== target) {
      this.clearInputStartupRead(recipient)
      const controller = new AbortController()
      const result = this.kernel.status(session.run.runId).then(run => this.initialInputWait(session, run, intent, 'conversation-start', controller.signal))
      const next: InputStartupRead = { target, controller,
        result: result.catch(error => {
          if (!controller.signal.aborted) this.publishInputStartupFailure(session, error)
          return undefined
        }) }
      this.inputStartupReads.set(recipient, next)
      read = next
    }
    const observed = read
    void observed.result.then(async reason => {
      if (reason === undefined || observed.controller.signal.aborted || context.controller.signal.aborted) return
      if (reason === null) {
        context.requested = true
        void this.scheduleInputWaiting(recipient)
        return
      }
      if (await this.messageQueue.recordInputWaiting(context.ref, reason, {
        previous: waiting, signal: AbortSignal.any([observed.controller.signal, context.controller.signal])
      })) {
        const receipt = await this.inspectAgentInput({ key: context.ref.key })
        if (receipt) await this.publishInputReceipt(receipt)
      }
    }).catch(error => { if (!observed.controller.signal.aborted && !context.controller.signal.aborted) this.publishInputStartupFailure(session, error) })
  }

  private publishInputStartupFailure(session: AgentMuxAgentSession, error: unknown): void {
    const failure = deliveryFailure(error)
    this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId, code: 'AGENT_INITIAL_INPUT_UNCONFIRMED',
      message: failure.message, failure, evidence: { source: 'agentmux', observedAt: Date.now(), run: { ...session.run } } })
  }

  /** Automatic semantic text must never answer an unknown native setup screen. A live Hook
   * binding and elapsed time are observation conditions, not input permission. Exact native
   * transports qualify themselves in the Provider; an explicitly manual terminal intent keeps
   * its original current-terminal meaning and is never turned into a readiness probe. */
  private nativeSessionStarting(session: AgentMuxAgentSession, intent: AgentInputJournalIntent['admissionIntent']): boolean {
    if (intent.kind === 'manual-actor' || intent.kind === 'native-conversation') return false
    const provider = this.providers.get(session.providerId)
    const original = this.registry.findByRun(session.run)
    if (original?.nativeActor && provider.managedAcp?.protocolId === original.nativeActor.protocolId) {
      // The original authenticated ACP binding confirms readiness for this protocol.
      return !(session.nativeHandle?.kind === 'provider' && session.nativeHandle.providerId === provider.id &&
        this.acp.hasBinding(session.agentSessionId, session.run))
    }
    const nativeSubjectDeclared = provider.hook.nativeHandle !== undefined || provider.hook.processNativeIdentity === true
    const startupSemanticsDeclared = nativeSubjectDeclared || provider.hook.nativeSessionTransition !== undefined ||
      provider.readInputInitialization !== undefined || provider.prepareNativeInput !== undefined ||
      original?.agentSessionId === session.agentSessionId && original.nativeActor?.initializationControl === true
    // A lifecycle receipt locates this Run; it cannot invent a native startup
    // protocol for a Provider that only contributes the ordinary PTY contract.
    if (!startupSemanticsDeclared) return false
    const frontend = this.terminalFrontendWatches.get(session.agentSessionId)?.frontend
    if (frontend && sameRun(frontend.run, session.run) && frontend.initialization?.phase === 'ready') return false
    // A later failed history observation cannot revoke this Run's confirmed start.
    // A bare receipt/selected resume target still supplies no such positive fact.
    if (hasCurrentNativeMainBinding(session) && !(session.nativeSourceObservation &&
        sameRun(session.nativeSourceObservation.run, session.run) && session.nativeSourceObservation.state !== 'unknown')) return false
    return Boolean(provider.hook.nativeSessionTransition ||
      session.creation?.createdRun && sameRun(session.creation.createdRun, session.run) ||
      session.continuity?.newRun && sameRun(session.continuity.newRun, session.run) ||
      // A healthy same-Run entry may replace the current pointer with a
      // reattachment receipt. The original exact resume remains its start fact.
      Object.values(session.continuityOperations ?? {}).some(operation =>
        operation.agentSessionId === session.agentSessionId && operation.newRun && sameRun(operation.newRun, session.run)))
  }

  /** Explain only this original startup wait. Native channel/binding facts remain the
   * admission owner; an optional configuration read can never manufacture readiness. */
  private async initialInputWait(session: AgentMuxAgentSession, run: CtxmuxAdapterRun,
    intent: AgentInputJournalIntent['admissionIntent'], purpose: import('./agent-provider.js').AgentProviderInputInitializationContext['purpose'],
    signal?: AbortSignal): Promise<import('./agent-input-wait.js').AgentInputWaitReason | null> {
    if (!this.nativeSessionStarting(session, intent)) return null
    const provider = this.providers.get(session.providerId)
    const diagnostic = new AbortController()
    const timeout = AbortSignal.timeout(5_000)
    const observationSignal = AbortSignal.any([diagnostic.signal, timeout, ...(signal ? [signal] : [])])
    const unsubscribe = this.publisher.onSessionEvent(session.agentSessionId, event => {
      if (event.type === 'agent-session' && (!sameRun(event.session.run, session.run) ||
          !this.nativeSessionStarting(event.session, intent))) diagnostic.abort(new AgentMuxError(
        'The original Session input qualification changed; only its optional diagnostic reader was cancelled.', 'AGENT_INPUT_QUALIFICATION_CHANGED'))
    })
    let observed: import('./agent-provider.js').AgentProviderInputInitialization
    try {
      observed = await observePromptInput(observationSignal, async () => {
        const frontend = this.terminalFrontendWatches.get(session.agentSessionId)?.frontend
        if (frontend?.run.runId === session.run.runId && frontend.initialization?.blocker) return structuredClone(frontend.initialization.blocker)
        if (!provider.readInputInitialization) return { state: 'unknown' as const, reason: 'native-input-unconfirmed' as const, source: 'unavailable' as const, scope: 'unknown' as const }
        const native = { ...this.providerLaunch(session, run), workspacePath: session.workspacePath,
          ...(session.nativeHandle ? { nativeHandle: session.nativeHandle } : {}) }
        const env = await this.kernel.readRunEnvironment(run.runId, observationSignal)
        if (!env) throw new AgentMuxError('The original process environment is unconfirmed.', 'AGENT_INITIALIZATION_ENVIRONMENT_UNCONFIRMED')
        observationSignal.throwIfAborted()
        return await provider.readInputInitialization!({ ...native, env, workspacePath: session.workspacePath,
          agentSessionId: session.agentSessionId, run: { ...session.run }, purpose, ...(run.pid === null ? {} : { processId: run.pid }),
          ...(session.nativeHandle ? { nativeHandle: session.nativeHandle } : {}), signal: observationSignal })
      })
    } catch {
      signal?.throwIfAborted()
      observed = { state: 'unknown', reason: 'inspection-unavailable', source: 'unavailable', scope: 'unknown' }
    } finally { unsubscribe() }
    signal?.throwIfAborted()
    const current = await this.registry.refresh(session.agentSessionId, session.run), live = await this.kernel.status(run.runId)
    this.assertAgentRun(current, live)
    if (!sameRun(current.run, session.run) || live.pid !== run.pid || live.state.type !== 'running') throw new AgentMuxError(
      'The original initialization Run changed. Its saved input and operation are retained.', 'STALE_AGENT_SESSION')
    if (!this.nativeSessionStarting(current, intent)) return null
    // This diagnosis belongs to the original wait; it cannot grant input readiness.
    const initialization = parseInputInitialization({ ...observed, providerId: session.providerId, run: { ...session.run }, purpose, observedAt: Date.now(),
      ...(session.nativeHandle?.kind === 'provider' ? { nativeSessionId: session.nativeHandle.sessionId } : {}) })
    if (observed.state === 'pending' || observed.reason === 'native-input-unconfirmed') return { phase: 'session', reason: 'native-session-starting',
      wake: 'session-restored', initialization }
    const failure = deliveryFailure(new AgentMuxError(
      `The original native initialization is ${observed.state} (${observed.reason}). Keep this input and operation. Handle any required trust or login in the original terminal; this original input rechecks when native start is confirmed. Ordinary terminal input remains available.`,
      'AGENT_INITIAL_INPUT_UNCONFIRMED'))
    return { phase: 'service', reason: 'observation-failed', wake: 'session-restored', failure,
      observation: { phase: 'native-initialization' }, initialization }
  }

  private activateHookBinding(runId: string, binding: AgentHookBinding): void {
    this.hookBindings.set(runId, binding)
  }

  private forgetHookBinding(runId: string): void {
    this.hookBindings.delete(runId)
  }

  private canResumeInput(intent: AgentInputJournalIntent, session: AgentMuxAgentSession, messageContinuation = false): boolean {
    const expected = intent.environment
    // External continuation requires a live authenticated original author or recipient.
    // Persisted attribution never restores this permission on startup.
    const target = intent.admissionIntent
    const eligible = this.isRetainedHumanInput(intent) || messageContinuation && intent.source.kind === 'message'
    const sameSelectedSource = target.kind !== 'native-conversation' || session.nativeHandle?.kind === 'provider' &&
      target.source.providerId === session.nativeHandle.providerId && target.source.nativeSessionId === session.nativeHandle.sessionId
    return eligible && sameSelectedSource && expected.providerId === session.providerId && expected.executorId === session.executorId &&
      matchesProviderNativeSessionTarget(expected.nativeHandle, session.nativeHandle) &&
      sessionSemanticResumeSourceRuns(session).includes(intent.key.expectedRun.runId)
  }

  private async acceptInputWaiting(ref: AgentInputWaitRef, input: AgentMuxAgentPromptInput, admission: InputWaitAdmission): Promise<AgentInputSubmissionReceipt> {
    await this.retainOriginalInputWait(ref, input, admission)
    const receipt = (await this.inspectAgentInput({ key: ref.key }))!
    await this.publishInputReceipt(receipt)
    return receipt
  }

  private async retainOriginalInputWait(ref: AgentInputWaitRef, input: AgentMuxAgentPromptInput,
    { authorAgentSessionId, authority, messageContinuation = false, continueGate = false, committed }: InputWaitAdmission): Promise<void> {
    const saved = committed ?? await this.messageQueue.inspectInput({ key: ref.key })
    if (!saved) throw new AgentMuxError('Original input persistence is unconfirmed.', 'AGENT_INPUT_NOT_FOUND')
    if (isDeepStrictEqual(saved.control.ref, ref) && (saved.control.state === 'enabled' || continueGate && saved.control.state === 'dispatch-authorized' && saved.control.handoff) &&
        (committed || !await this.inspectAgentPromptSubmission(agentInputDeliveryKey(saved.control))) && !this.inputWaitingDisposed) {
      const id = agentInputJournalKey(ref.key)
      const previous = this.inputWaitingContexts.get(id)
      if (previous?.storageRetry && isDeepStrictEqual(previous.ref, ref)) {
        clearTimeout(previous.storageRetry)
        previous.storageRetry = undefined
        previous.requested = true
      }
      if (!previous) {
        // Only this original durable input can receive the live restrictions.
        // Completed RPC readers and persisted attribution are not grant owners.
        const accepted = authority?.retainForAcceptedInput ? await authority.retainForAcceptedInput(ref.key) : undefined
        const current = accepted ? await this.messageQueue.inspectInput({ key: ref.key }).catch(error => { accepted.release(); throw error }) : saved
        if (!current || !isDeepStrictEqual(current.control.ref, ref) ||
            current.control.state !== 'enabled' && !(continueGate && current.control.state === 'dispatch-authorized' && current.control.handoff) ||
            this.inputWaitingDisposed || this.inputWaitingContexts.has(id)) accepted?.release()
        else {
          const ownedAuthority = authority && { ...authority, ...(accepted ? { assertCurrent: accepted.assertCurrent } : {}) }
          if (ownedAuthority) delete ownedAuthority.retainForAcceptedInput
          const controller = new AbortController(), context: InputWaitingContext = { ref, input, messageContinuation, ...(continueGate ? { continueGate: true as const } : {}),
            controller, runtimeWake: true, sessionWake: this.isRetainedHumanInput(saved.intent) || messageContinuation, requested: true, active: false, sequence: saved.sequence,
            backgroundOrder: saved.intent.source.kind !== 'prompt' || saved.intent.source.authorHuman !== false ? 'protected' : saved.intent.source.backgroundPriority ? 'priority' : 'ordinary',
            ...(authorAgentSessionId ? { authorAgentSessionId } : {}), ...(ownedAuthority ? { authority: ownedAuthority } : {}) }
          this.inputWaitingContexts.set(id, context)
          const ids = this.inputWaitingByRecipient.get(ref.key.agentSessionId) ?? new Set<string>()
          ids.add(id); this.inputWaitingByRecipient.set(ref.key.agentSessionId, ids)
          controller.signal.addEventListener('abort', () => {
            const interruptedRecheck = context.storageRetry !== undefined
            clearTimeout(context.storageRetry)
            context.storageRetry = undefined
            accepted?.release()
            if (this.inputWaitingContexts.get(id) === context) this.inputWaitingContexts.delete(id)
            const ids = this.inputWaitingByRecipient.get(ref.key.agentSessionId)
            ids?.delete(id)
            if (!ids?.size) {
              this.inputWaitingByRecipient.delete(ref.key.agentSessionId)
              this.clearInputStartupRead(ref.key.agentSessionId)
            }
            else if (interruptedRecheck && !this.inputWaitingDisposed) void this.scheduleInputWaiting(ref.key.agentSessionId)
          }, { once: true })
          if (input.signal?.aborted) controller.abort(input.signal.reason)
          else input.signal?.addEventListener('abort', () => controller.abort(input.signal!.reason), { once: true, signal: controller.signal })
        }
      }
      // The durable journal owns this wait before the reply is read.
      // Closing the RPC reader does not revoke the original input authority.
      void this.scheduleInputWaiting(ref.key.agentSessionId)
    }
  }

  private scheduleInputWaiting(recipient: string): Promise<void> {
    const running = this.inputWaitingRecipients.get(recipient)
    if (running) { running.again = true; return running.pending }
    const state = { again: false, pending: Promise.resolve() }
    state.pending = Promise.resolve().then(async () => {
      do {
        state.again = false
        const relevant = [...(this.inputWaitingByRecipient.get(recipient) ?? [])].flatMap(id => {
          const value = this.inputWaitingContexts.get(id)
          return value && (value.requested || value.storageRetry) ? [value] : []
        })
          .sort((a, b) => a.sequence - b.sequence)
        const ordered: InputWaitingContext[] = [], ordinary: InputWaitingContext[] = []
        for (const context of relevant) {
          if (context.continueGate || context.storageRetry || context.backgroundOrder === 'protected') {
            ordered.push(...ordinary.splice(0), context)
          } else if (context.backgroundOrder === 'priority') ordered.push(context)
          else ordinary.push(context)
        }
        ordered.push(...ordinary)
        for (const context of ordered) {
          if (context.controller.signal.aborted) continue
          if (context.storageRetry) break
          context.requested = false
          context.active = true
          try {
            await this.advanceInputWaiting(context)
            context.storageRetries = 0
          } catch (error) {
            if (context.controller.signal.aborted) continue
            const retries = context.storageRetries ?? 0, delay = inputStorageRetryDelay(error, retries)
            if (!retries || delay === undefined) this.publisher.publish({ type: 'agent-error', agentSessionId: recipient, code: 'AGENT_INPUT_WAIT_OBSERVATION_UNCONFIRMED',
              message: error instanceof Error ? error.message : String(error), failure: deliveryFailure(error),
              evidence: { source: 'agentmux', observedAt: Date.now(), run: context.ref.key.expectedRun } })
            if (delay !== undefined) {
              context.storageRetries = retries + 1
              context.storageRetry = setTimeout(() => {
                context.storageRetry = undefined
                context.requested = true
                void this.scheduleInputWaiting(recipient)
              }, delay).unref()
              break
            }
            context.controller.abort()
            // Keep the durable ref. An explicit rejoin can rebuild its
            // observation without holding a stalled live grant.
            const receipt = await this.inspectAgentInput({ key: context.ref.key }).catch(() => null)
            if (receipt) await this.publishInputReceipt(receipt)
          } finally {
            context.active = false
          }
          if (state.again) break
        }
      } while (state.again && !this.inputWaitingDisposed)
    }).catch(error => {
      this.publisher.publish({ type: 'agent-error', agentSessionId: recipient, code: 'AGENT_INPUT_WAIT_OBSERVATION_UNCONFIRMED',
        message: error instanceof Error ? error.message : String(error), failure: deliveryFailure(error), evidence: { source: 'agentmux', observedAt: Date.now() } })
    }).finally(() => { if (this.inputWaitingRecipients.get(recipient) === state) this.inputWaitingRecipients.delete(recipient) })
    this.inputWaitingRecipients.set(recipient, state)
    return state.pending
  }

  private async advanceInputWaiting(context: InputWaitingContext): Promise<void> {
    const key = context.ref.key
    const release = () => { context.controller.abort() }
    const saved = await this.messageQueue.inspectInput({ key })
    const sameWait = saved && isDeepStrictEqual(saved.control.ref, context.ref)
    const claim = sameWait ? await this.inspectAgentPromptSubmission(agentInputDeliveryKey(saved.control)) : null
    if (sameWait && !claim && context.storageRetries && saved.control.state === 'dispatch-authorized' && saved.control.handoff) {
      // The existing handoff rechecks the frozen plan, store lease and claim
      // absence under the original gate before continuing.
      context.continueGate = true
    }
    if (!sameWait || claim || saved.control.state !== 'enabled' && !(context.continueGate && saved.control.state === 'dispatch-authorized' && saved.control.handoff)) {
      release()
      const receipt = context.storageRetries && saved ? await this.inspectAgentInput({ key }).catch(() => null) : null
      if (receipt) await this.publishInputReceipt(receipt)
      return
    }
    const continuation = this.isRetainedHumanInput(saved.intent) || context.messageContinuation === true
    const waiting = async (reason: import('./agent-input-wait.js').AgentInputWaitReason) => {
      context.runtimeWake = reason.wake === 'runtime-restored'
      context.sessionWake = reason.wake === 'session-restored' || reason.wake === 'runtime-restored' && continuation
      if (!context.runtimeWake && !context.sessionWake) context.requested = false
      const recorded = await this.messageQueue.recordInputWaiting(context.ref, reason)
      const failure = reason.phase === 'native-environment' ? reason.observation?.failure : reason.failure
      if (!recorded && failure) this.publisher.publish({ type: 'agent-error', agentSessionId: key.agentSessionId,
        code: 'AGENT_INPUT_WAIT_OBSERVATION_UNCONFIRMED', message: failure.message, failure,
        evidence: { source: 'agentmux', observedAt: Date.now(), run: key.expectedRun } })
      // No event can advance this observation. Keep the durable waiting ref,
      // and release its credentials until an explicitly authorized rejoin.
      if (!context.runtimeWake && !context.sessionWake) release()
    }
    if (!this.connected || !this.kernel.isConnected()) {
      await waiting({ phase: 'runtime', reason: 'runtime-unavailable', wake: 'runtime-restored' })
    } else {
      let targetChanged = false
      let attemptRun = key.expectedRun
      let dispatchDeclined = false
      let authorizationFailed = false
      let dispatchAuthorized = false
      const authority = context.authority && { ...context.authority, assertCurrent: async () => {
        try {
          // This is a restrict-only read, not a grant or a side effect. Once the
          // original waiting generation stops, abandon its observer even when
          // a foreign authority reader does not settle. Its late result cannot
          // revive the old gate or authorize the next input.
          if (dispatchAuthorized && !context.continueGate) await context.authority!.assertCurrent()
          else await observePromptInput(context.controller.signal, () => context.authority!.assertCurrent())
        } catch (error) { authorizationFailed = true; throw error }
      } }
      let preparationPhase: 'current-run' | 'input-coordination' = 'current-run'
      try {
        const selected = await this.currentStoredAgentSession(key.agentSessionId)
        attemptRun = { ...selected.run }
        const deliveryKey = context.continueGate ? agentInputDeliveryKey(saved.control) : { ...agentInputDeliveryKey(saved.control), expectedRun: { ...selected.run } } as AgentPromptInputKey
        const assertTarget = (value: AgentMuxAgentSession) => {
          const expected = saved.intent.environment
          targetChanged = !sameRun(value.run, deliveryKey.expectedRun) || expected.providerId !== value.providerId || expected.executorId !== value.executorId ||
            !sameRun(value.run, key.expectedRun) && !this.canResumeInput(saved.intent, value, context.messageContinuation)
          if (targetChanged) throw new AgentMuxError('The saved input is not authorized for this Session recovery target. Its original intent is retained.', 'AGENT_PROMPT_SOURCE_CHANGED')
        }
        assertTarget(selected)
        const current = await this.registry.refresh(key.agentSessionId, selected.run)
        assertTarget(current)
        const assertCurrentTarget = async () => { assertTarget(await this.currentStoredAgentSession(key.agentSessionId)) }
        try { await authority?.assertCurrent() } catch (error) {
          if (context.controller.signal.aborted) throw error
          await waiting({ phase: 'authorization', reason: 'author-authorization-needed', wake: 'explicit-rejoin', failure: deliveryFailure(error) })
          const receipt = await this.inspectAgentInput({ key })
          if (receipt) await this.publishInputReceipt(receipt)
          return
        }
        preparationPhase = 'input-coordination'
        if (context.continueGate && saved.control.handoff?.carrier.kind === 'launch') {
          await this.recovery.continuePreparedMessageInput(context.ref, saved.control.handoff.carrier)
          release(); return
        }
        context.observedTarget ??= this.inputWaitingTarget(current)
        context.sessionWake = true
        const frozen = saved.control.retry ? (await this.inspectAgentPromptSubmission(saved.control.retry.previousKey))?.admission?.intent : undefined
        if (saved.control.retry && !frozen) throw new AgentMuxError('The exact previous input recipe is unavailable. Its successor remains waiting.', 'AGENT_INPUT_READ_UNCONFIRMED')
        await this.submitPromptInternal({ ...context.input, operationId: agentPromptInputId(deliveryKey), expectedRun: deliveryKey.expectedRun, signal: context.controller.signal }, context.authorAgentSessionId, assertTarget, undefined, authority, key.kind,
          { sourceKey: key, deliveryKey, ...(frozen ? { frozen } : {}), ...(context.continueGate ? { handoff: saved.control.handoff! } : {}),
            assertTerminalStartup: session => {
              if (this.nativeSessionStarting(session, saved.intent.admissionIntent)) throw new TerminalStartupPending()
            },
            ...(saved.intent.source.kind === 'prompt' && saved.intent.source.backgroundPriority ? { nativeIdleOnly: true } : {}), authorizeDispatch: async (lease, carrier) => {
            const link = await this.messageQueue.authorizeInputDispatch(context.ref, context.controller.signal, { key: deliveryKey,
              claimsAbsent: async () => {
                if (await this.inspectAgentPromptSubmission(deliveryKey)) return false
                const retry = saved.control.retry
                if (!retry) return !await this.inspectAgentPromptSubmission(key)
                const prior = await this.inspectAgentPromptSubmission(retry.previousKey)
                return prior?.admission?.inputDispatch?.gateId === retry.previousGateId &&
                  prior.admission.inputDispatch.ref.waitGeneration === retry.previousWaitGeneration &&
                  Boolean(agentPromptNotApplied({ run: prior.run, promptCompletionAdmission: prior.admission, ...(prior.terminalPromptSubmission ? { terminalPromptSubmission: prior.terminalPromptSubmission } : {}) }))
              },
              assertTarget: assertCurrentTarget }, { lease, carrier, ...(context.continueGate ? { continueOriginalGate: true as const } : {}) })
            dispatchDeclined = link === null
            dispatchAuthorized = link !== null
            return link
          } })
        if (key.kind === 'message') await this.messageQueue.recordDelivery(key.messageId, 'delivered')
        release()
      } catch (error) {
        const controlled = await this.messageQueue.inspectInput({ key })
        const admission = await this.inspectAgentPromptSubmission(controlled ? agentInputDeliveryKey(controlled.control) : key)
        const terminalStartup = error instanceof TerminalStartupPending
        const nativeStartupCandidate = error instanceof AgentMuxError &&
          (error.code === 'AGENT_NATIVE_INPUT_UNAVAILABLE' || error.code === 'AGENT_ACP_ACTOR_UNCONFIRMED') &&
          error.controlFailure?.disposition === 'not_applied'
        const mayObserveStartup = !admission && !context.controller.signal.aborted && !authorizationFailed && this.kernel.isConnected() &&
          (controlled?.control.state === 'enabled' && (terminalStartup || nativeStartupCandidate) ||
            terminalStartup && context.continueGate && controlled?.control.handoff?.carrier.kind === 'pty')
        if (mayObserveStartup) try {
          const current = await this.currentStoredAgentSession(key.agentSessionId)
          if (sameRun(current.run, attemptRun)) {
            if (this.nativeSessionStarting(current, saved.intent.admissionIntent)) {
              const startup = { phase: 'session', reason: 'native-session-starting', wake: 'session-restored' } as const
              await waiting(startup)
              this.observeWaitingInputStartup(context, current, saved.intent.admissionIntent, startup)
              const receipt = await this.inspectAgentInput({ key })
              if (receipt) await this.publishInputReceipt(receipt)
              return
            }
            if (terminalStartup) {
              // Startup settled between carrier selection and reading its diagnostic.
              context.requested = true
              void this.scheduleInputWaiting(key.agentSessionId)
              return
            }
          }
        } catch (observationError) { error = observationError }
        if (!admission && controlled && isDeepStrictEqual(controlled.control.ref, context.ref) &&
            (controlled.control.state === 'enabled' || controlled.control.state === 'dispatch-authorized' && controlled.control.handoff) &&
            (isInputStorageFailure(error) || canWaitForInputStorage(error))) {
          throw error
        }
        if (admission || controlled?.control.state !== 'enabled') {
          release()
          // The original stop/gate/Native outcome remains unchanged. An
          // additional preparation/cleanup failure is still observable; only
          // this exact caller's expected abort reason is already accounted for.
          if (!dispatchDeclined && (!context.controller.signal.aborted || error !== context.controller.signal.reason)) this.publisher.publish({
            type: 'agent-error', agentSessionId: key.agentSessionId, code: 'AGENT_INPUT_WAIT_OBSERVATION_UNCONFIRMED',
            message: error instanceof Error ? error.message : String(error), failure: deliveryFailure(error),
            evidence: { source: 'agentmux', observedAt: Date.now(), run: key.expectedRun } })
        }
        else {
          let targetReadFailure: ReturnType<typeof deliveryFailure> | undefined
          if (continuation && !context.controller.signal.aborted && !authorizationFailed) {
            // Preparation can fail before assertTarget runs. Recheck the exact
            // owner, rather than interpreting a Provider/Runtime error label.
            try {
              const current = await this.currentStoredAgentSession(key.agentSessionId)
              targetChanged ||= !sameRun(current.run, attemptRun)
            } catch (observationError) {
              targetReadFailure = deliveryFailure(observationError)
              // Preserve the original preparation failure separately from the
              // failed target observation; relevant owner facts can retry it.
              this.publisher.publish({ type: 'agent-error', agentSessionId: key.agentSessionId,
                code: 'AGENT_INPUT_WAIT_OBSERVATION_UNCONFIRMED', message: error instanceof Error ? error.message : String(error),
                failure: deliveryFailure(error), evidence: { source: 'agentmux', observedAt: Date.now(), run: attemptRun } })
            }
          }
          await waiting(context.controller.signal.aborted
          ? { phase: 'observer', reason: 'observer-stopped', wake: 'explicit-rejoin', failure: deliveryFailure(error), observation: { phase: preparationPhase } }
          : authorizationFailed
          ? { phase: 'authorization', reason: 'author-authorization-needed', wake: 'explicit-rejoin', failure: deliveryFailure(error) }
          : !this.connected || !this.kernel.isConnected()
          ? { phase: 'runtime', reason: 'runtime-unavailable', wake: 'runtime-restored', failure: deliveryFailure(error) }
          : targetReadFailure
          ? { phase: 'service', reason: 'observation-failed', wake: 'session-restored', failure: targetReadFailure, observation: { phase: 'current-target' } }
          : continuation && (targetChanged || error instanceof AgentMuxError && ['STALE_AGENT_SESSION', 'AGENT_RUN_NOT_RUNNING'].includes(error.code))
          ? { phase: 'session', reason: 'session-resume-needed', wake: 'session-restored', failure: deliveryFailure(error) }
          : error instanceof AgentMuxError ? { phase: 'input-environment', reason: targetChanged ? 'original-target-changed' : 'original-input-unconfirmed', wake: 'explicit-rejoin',
            failure: deliveryFailure(error), observation: { phase: preparationPhase } }
          : { phase: 'service', reason: 'observation-failed', wake: 'explicit-rejoin', failure: deliveryFailure(error), observation: { phase: preparationPhase } })
        }
      }
    }
    const receipt = await this.inspectAgentInput({ key })
    if (receipt) await this.publishInputReceipt(receipt)
  }

  /** Read the original failed invocation, including while its Agent or Runtime is unavailable. */
  async readDeliveryAttempt(logId: string): Promise<DeliveryAttemptLookup> {
    return await this.deliveryAttempts.read(logId)
  }

  /** Save an exact future message through the same durable Session owner as Input. */
  async saveAgentFuturePromptIntent(input: { agentSessionId: string; intentId: string; operationId: string; prompt: string; agentMuxNote?: string; active: boolean; inputEpoch?: string; expectedRun?: AgentMuxAgentSession['run'];
    caller?: { agentSessionId: string; capability: string }; sourceDevice?: import('./types.js').AgentOperationDevice; continuitySource?: import('./automatic-input-source.js').AutomaticInputSource }): Promise<void> {
    this.requireConnected()
    if ('authorHuman' in input || 'authorAgentSessionId' in input) throw new AgentMuxError('Future-message authors come from the original authenticated owner.', 'MESSAGE_SENDER_MISMATCH')
    const continuitySource = input.continuitySource === undefined ? undefined : parseAutomaticInputSource(input.continuitySource)
    if (continuitySource && input.caller) throw new AgentMuxError('An Agent message does not authorize standing lifecycle maintenance.', 'CONTROL_PERMISSION_DENIED')
    const intentId = safeId(input.intentId, 'Future message intent id')
    const operationId = safeId(input.operationId, 'Future message operation id')
    if (typeof input.active !== 'boolean' || typeof input.prompt !== 'string' ||
      input.agentMuxNote !== undefined && typeof input.agentMuxNote !== 'string') throw new AgentMuxError('A future message needs exact content and an explicit active state.', 'INVALID_AGENT_PROMPT')
    const composed = composeAgentPrompt(input.prompt, input.agentMuxNote)
    if (!composed.text.trim()) throw new AgentMuxError('A future message needs nonempty original content or AgentMux context.', 'INVALID_AGENT_PROMPT')
    const session = this.requireAgentSession(input.agentSessionId)
    if (input.expectedRun && !sameRun(session.run, input.expectedRun)) throw new AgentMuxError('The original future intent belongs to another Run. No later automatic intent was changed.', 'STALE_AGENT_SESSION')
    await this.store.withPromptSubmission(session.agentSessionId, async () => {
      // Observe the original Store cut before evaluating this already-frozen request; never fill its epoch from this read.
      await this.registry.refresh(session.agentSessionId, session.run)
      let authorAgentSessionId: string | undefined
      if (input.caller) {
        const sender = await this.authorizeAgentCaller(input.caller.capability, input.caller.agentSessionId)
        await this.authorizeAgentMessage({ capability: input.caller.capability, callerAgentSessionId: sender.agentSessionId,
          senderAgentSessionId: sender.agentSessionId, senderSessionId: sender.agentSessionId, senderRunId: sender.run.runId,
          recipientSessionId: session.agentSessionId, recipientRunId: session.run.runId })
        authorAgentSessionId = sender.agentSessionId
      }
      await this.updateExactAgentSession(session.agentSessionId, session.run, current => {
      if (input.active) assertAgentInputEpoch(current, input)
      const intents = { ...current.futurePromptIntents }, previous = intents[intentId]
      if (previous?.continuitySource && input.caller) throw new AgentMuxError('An Agent message cannot change the original standing maintenance intent.', 'CONTROL_PERMISSION_DENIED')
      if (previous && (previous.operationId !== operationId || previous.prompt !== composed.text || continuitySource && !sameAutomaticInputSource(previous.continuitySource, continuitySource))) throw new AgentMuxError('Future intent identity was reused with different content.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      intents[intentId] = { ...previous, ...(input.active ? optionalInputEpoch(input.inputEpoch) : {}), ...(continuitySource ? { continuitySource } : {}), operationId, prompt: composed.text, active: input.active,
        message: previous?.message ?? { ...(input.prompt.trim() ? { userContent: input.prompt } : {}), ...(composed.systemContext ? { systemContext: composed.systemContext } : {}),
          ...(authorAgentSessionId ? { authorAgentSessionId } : {}), ...(input.sourceDevice ? { sourceDevice: structuredClone(input.sourceDevice) } : {}) } }
      return { ...current, futurePromptIntents: intents, updatedAt: Date.now() }
      }, intentId)
    })
  }

  /** Route an exact historical question reply without guessing the live terminal's active editor. */
  async replySessionQuestion(input: AgentMuxSessionQuestionReplyInput, context?: AgentInputCallContext): Promise<AgentSessionQuestionReplyReceipt> {
    const observationId = await this.moteInputs.prepare({kind:'prompt',key:{kind:'prompt',agentSessionId:input.agentSessionId,expectedRun:input.expectedRun,submissionId:input.operationId}},input.moteSource,input.authorHuman === true && !input.externalAction)
    try {
      const receipt = await this.replySessionQuestionOwned(input,context)
      return observationId ? {...receipt,moteObservationId:observationId} : receipt
    }
    finally { if (input.moteSource) this.moteInputs.changed(input.agentSessionId) }
  }
  private async replySessionQuestionOwned(input: AgentMuxSessionQuestionReplyInput, context?: AgentInputCallContext): Promise<AgentSessionQuestionReplyReceipt> {
    const condition = validateAgentPromptCondition(input)
    input = { ...input, ...condition, source: { ...input.source },
      answers: Array.isArray(input.answers) ? input.answers.map(answer => ({ ...answer })) : input.answers }
    let authority: import('./prompt-submission.js').AgentPromptInputAuthority | undefined
    if (input.externalAction !== undefined) {
      const identity = parseAgentExternalInteractionAuthor(input.externalAction), owner = context?.externalQuestion
      if (!owner || input.authorHuman !== undefined || !isDeepStrictEqual(identity, owner.identity)) throw new AgentMuxError(
        'The original external question authority is unavailable. Retain its action; local answers remain available.', 'EXTERNAL_INTERACTION_AUTHORITY_UNCONFIRMED')
      input = { ...input, externalAction: identity }
      const frozen = structuredClone(input)
      authority = { assertCurrent: async () => { await context?.assertCurrent?.(); await owner.assertCurrent(structuredClone(frozen)) } }
      await authority.assertCurrent()
    }
    safeId(input.operationId, 'Question reply operation id')
    input.signal?.throwIfAborted()
    const session = await this.registry.resolveMetadata(input.agentSessionId, 'local', () => input.signal?.throwIfAborted())
    if (!sameRun(session.run, condition.expectedRun)) throw new AgentMuxError(
      'Agent Session changed before its question was answered.', 'STALE_AGENT_SESSION')
    if (!input.source || input.source.providerId !== session.providerId ||
      typeof input.source.nativeSessionId !== 'string' || !input.source.nativeSessionId ||
      typeof input.turnId !== 'string' || !input.turnId || typeof input.recordId !== 'string' || !input.recordId ||
      !Array.isArray(input.answers) || !input.answers.length || input.answers.some(answer =>
        !answer || typeof answer.questionId !== 'string' || !answer.questionId || typeof answer.answer !== 'string' || !answer.answer.trim())) {
      throw new AgentMuxError('A question reply requires an exact source, record and answers.', 'INVALID_AGENT_QUESTION_REPLY')
    }
    if (session.nativeHandle?.kind === 'provider' && session.nativeHandle.sessionId !== input.source.nativeSessionId) {
      throw new AgentMuxError('The question belongs to another native source.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
    }
    const provider = this.providers.get(session.providerId)
    if (provider.catalog.capabilities.asyncQuestionReply !== 'native-input' || !provider.planQuestionReply) throw new AgentMuxError(
      'This Provider does not expose direct asynchronous question replies. The original question, answer and terminal remain available.',
      'AGENT_QUESTION_REPLY_UNSUPPORTED')
    const record = await this.readConversationNativeRecord(session.agentSessionId, input.source, input.recordId, input.signal, input)
    const prompt = provider.planQuestionReply(record, input.answers)
    const assertSource = (current: AgentMuxAgentSession): void => {
      const handle = current.nativeHandle
      if (handle?.kind !== 'provider' || handle.providerId !== input.source.providerId || handle.sessionId !== input.source.nativeSessionId) throw new AgentMuxError(
        'The question belongs to another original native source. No reply was sent; the original work remains available.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
    }
    assertSource(session)
    await this.submitPromptInternal({ ...condition, agentSessionId: session.agentSessionId, operationId: input.operationId,
      prompt, execution: 'default', ...(input.authorHuman === undefined ? {} : { authorHuman: input.authorHuman }),
      ...(input.sourceDevice ? { sourceDevice: input.sourceDevice } : {}), sourceChannel: input.sourceChannel ?? 'question-reply',
      ...(input.signal ? { signal: input.signal } : {}) }, undefined, assertSource, undefined, authority, 'prompt', undefined, { source: input.source, turnId: input.turnId, recordId: input.recordId, questionIds: input.answers.map(answer => answer.questionId), ...(input.externalAction ? { externalAction: input.externalAction } : {}) })
    return { agentSessionId: session.agentSessionId, source: { ...input.source }, recordId: input.recordId,
      questionIds: input.answers.map(answer => answer.questionId), operationId: input.operationId, outcome: 'submitted' }
  }

  private async submitPromptInternal(input: AgentMuxAgentPromptInput, authorAgentSessionId?: string,
    assertSession?: (session: AgentMuxAgentSession) => void, assertInput?: () => void,
    authority?: import('./prompt-submission.js').AgentPromptInputAuthority, producer: 'prompt' | 'message' = 'prompt',
    inputControl?: WaitingPromptControls,
    questionReply?: AgentPromptMessageContent['questionReply'], platformNotification?: AgentMuxMessageNotification): Promise<void> {
    const startedAt = Date.now()
    const id = (value: unknown): string | null => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\0\r\n]/u.test(value) ? value : null
    let sourceDevice: import('./types.js').AgentOperationDevice | undefined
    try { if (input?.sourceDevice !== undefined) sourceDevice = normalizeOperationDevice(input.sourceDevice) } catch { /* Invalid provenance remains unavailable in this diagnostic. */ }
    const captured = {
      agentSessionId: id(input?.agentSessionId), operationId: id(input?.operationId), expectedRunId: id(input?.expectedRun?.runId),
      afterSubmissionId: id(input?.afterSubmissionId), conditionAvailable: id(input?.expectedRun?.runId) !== null &&
        (input?.afterSubmissionId === null || id(input?.afterSubmissionId) !== null),
      promptDigest: typeof input?.prompt === 'string' ? createHash('sha256').update(input.prompt).digest('hex') : null,
      execution: input?.execution === undefined ? 'default' as const : input.execution === 'default' || input.execution === 'immediate' ? input.execution : null,
      ...(sourceDevice ? { sourceDevice } : {})
    }
    let stage = 'validation'
    try {
      assertInput?.()
      await this.performPromptSubmission(input, authorAgentSessionId, assertSession, value => { stage = value }, authority, producer, inputControl, questionReply, platformNotification)
    } catch (error) {
      if (error instanceof TerminalStartupPending) throw error
      // All observations below come from this invocation's failure boundary. Missing
      // projections stay missing; they do not authorize replay of the logical message.
      const { operationId, agentSessionId } = captured
      let session: AgentMuxAgentSession | undefined
      try { if (agentSessionId) session = this.registry.get(agentSessionId) } catch { /* Exact projection unavailable. */ }
      const phase = (value: import('./types.js').AgentTerminalInputPhaseState | undefined): DeliveryInputPhase | null =>
        value ? { operationId: value.operationId, startByte: value.inputByteRange.startByte,
          endByte: value.inputByteRange.endByte, acknowledged: value.acknowledged, notApplied: value.notApplied === true } : null
      const admission = session?.promptCompletionAdmission, submission = session?.terminalPromptSubmission
      const matching = operationId !== null && submission?.submissionId === operationId ? submission : undefined
      const record: DeliveryAttempt = {
        ...captured, logId: newDeliveryLogId(), source: 'core', hostId: session?.hostId ?? null,
        startedAt, failedAt: Date.now(), stage, error: deliveryFailure(error),
        ...(session ? { observation: { source: 'core-session-projection' as const, observedAt: Date.now(), runId: session.run.runId,
          submissionId: admission?.submissionId ?? null,
          admissionAcknowledged: admission?.submissionId === operationId ? admission.acknowledged ?? null : null,
          payload: phase(matching?.payload), submit: phase(matching?.submit) } } : {})
      }
      let issue: string | null = null
      try { issue = (await this.deliveryAttempts.record(record)).issue }
      catch (diagnosticError) { issue = `Delivery diagnostic could not be retained: ${diagnosticError instanceof Error ? diagnosticError.message : String(diagnosticError)}` }
      const original = error && typeof error === 'object' ? error as { code?: unknown; detail?: unknown } : null
      const failure = deliveryFailure(error)
      const message = error instanceof Error ? error.message : String(error)
      const reported = new AgentMuxError(issue ? `${message} ${issue}` : message,
        typeof original?.code === 'string' ? original.code : (error instanceof Error ? error.name : 'AGENT_PROMPT_FAILED'),
        typeof original?.detail === 'string' ? original.detail : undefined, failure.controlFailure, record.logId)
      Object.defineProperty(reported, 'cause', { value: error, configurable: true })
      throw reported
    }
  }

  private async performPromptSubmission(input: AgentMuxAgentPromptInput, authorAgentSessionId?: string,
    assertSession?: (session: AgentMuxAgentSession) => void, stage: (value: string) => void = () => {},
    authority?: import('./prompt-submission.js').AgentPromptInputAuthority, producer: 'prompt' | 'message' = 'prompt',
    inputControl?: WaitingPromptControls,
    questionReply?: AgentPromptMessageContent['questionReply'], platformNotification?: AgentMuxMessageNotification): Promise<void> {
    stage('connection')
    this.requireConnected()
    stage('validation')
    if (input.execution !== undefined && input.execution !== 'default' && input.execution !== 'immediate') {
      throw new AgentMuxError('Prompt execution intent is invalid.', 'INVALID_AGENT_PROMPT')
    }
    if (input.admissionIntent !== undefined && (Object.hasOwn(input, 'afterSubmissionId') ||
        input.execution !== 'immediate' || input.expectedCompletionId !== undefined || input.expectedFutureIntent !== undefined ||
        input.expectedInputByte !== undefined || input.preparationRetry !== undefined)) {
      throw new AgentMuxError('Manual actor input cannot replace an exact condition or automatic/request intent.', 'INVALID_AGENT_PROMPT')
    }
    if (input.execution === 'immediate' && (input.expectedCompletionId !== undefined || input.expectedFutureIntent !== undefined)) {
      throw new AgentMuxError('Automatic admission cannot authorize immediate manual input.', 'INVALID_AGENT_PROMPT')
    }
    if (input.preparationRetry && (typeof input.preparationRetry !== 'object' || Array.isArray(input.preparationRetry) ||
        Object.keys(input.preparationRetry).some(key => key !== 'inputByte' && key !== 'nativeSourceId') ||
        input.execution !== 'immediate' || !Number.isSafeInteger(input.preparationRetry.inputByte) ||
        input.preparationRetry.inputByte < 0 || typeof input.preparationRetry.nativeSourceId !== 'string' || !input.preparationRetry.nativeSourceId || input.preparationRetry.nativeSourceId.length > 4096)) {
      throw new AgentMuxError('Preparation retry requires the original finite input and native-source fence.', 'INVALID_AGENT_PROMPT')
    }
    const content = input.prompt
    if (input.expectedFutureIntent !== undefined && (input.expectedCompletionId !== undefined || input.authorHuman === true || input.allowUncertainTurn ||
        !input.expectedFutureIntent.intentId || !Number.isSafeInteger(input.expectedFutureIntent.occurrenceAt) || input.expectedFutureIntent.occurrenceAt < 0 || input.expectedInputByte === undefined)) {
      throw new AgentMuxError('A saved future message requires its exact occurrence and input fence.', 'INVALID_AGENT_PROMPT')
    }
    if (input.expectedInputByte !== undefined && ((input.expectedCompletionId === undefined && input.expectedFutureIntent === undefined &&
        !(platformNotification?.mode === 'idle' && platformNotification.idle?.nativeEvidence)) ||
        !Number.isSafeInteger(input.expectedInputByte) || input.expectedInputByte < 0)) {
      throw new AgentMuxError('Automatic prompt admission requires its completion and finite input fence together.', 'INVALID_AGENT_PROMPT')
    }
    if (!content.trim() && !input.agentMuxNote?.trim()) throw new AgentMuxError('Agent prompt cannot be empty.', 'INVALID_AGENT_PROMPT')
    // Producer facts come from explicit input, never by parsing the user's string.
    const inputContext = input.inputContext === undefined ? undefined : parseBrowserInputContext(input.inputContext)
    if (platformNotification && (platformNotification.key.submissionId !== input.operationId || platformNotification.key.agentSessionId !== input.agentSessionId ||
        !isDeepStrictEqual(platformNotification.key.expectedRun, input.expectedRun) || input.authorHuman !== undefined || authorAgentSessionId !== undefined ||
        input.agentMuxNote !== undefined || inputContext !== undefined || !isDeepStrictEqual(await this.messageQueue.readNotification(input.operationId), platformNotification))) throw new AgentMuxError(
      'The original platform notification input is not confirmed.', 'INVALID_A2A_NOTIFICATION')
    const composed = platformNotification ? { text: platformNotification.wire, systemContext: platformNotification.wire } : composeAgentPrompt(content, input.agentMuxNote, inputContext)
    // A message's authored envelope was already checked against the immutable
    // journal. Resume its original Input recipe; a newer formatter or reminder
    // cannot change bytes or producer facts after a possibly applied claim.
    const frozen = inputControl?.frozen ?? (producer === 'message' || input.agentMuxNote || inputContext || platformNotification ? (await this.inspectAgentPromptSubmission(inputControl?.deliveryKey ?? {
      agentSessionId: input.agentSessionId, expectedRun: input.expectedRun,
      ...(producer === 'message' ? { kind: 'message', messageId: input.operationId } : { kind: 'prompt', submissionId: input.operationId })
    }))?.admission?.intent : undefined)
    const waiting = input.admissionIntent !== undefined ? await this.messageQueue.inspectInput({ key: inputControl?.sourceKey ?? {
      agentSessionId: input.agentSessionId, expectedRun: input.expectedRun,
      ...(producer === 'message' ? { kind: 'message', messageId: input.operationId } : { kind: 'prompt', submissionId: input.operationId }) } }) : undefined
    const waitingSource = waiting?.intent.source.kind === 'prompt' ? waiting.intent.source : undefined
    const messageSource = waiting?.intent.source.kind === 'message' ? waiting.intent.source : undefined
    const systemContext = messageSource?.representation?.reminder ?? composed.systemContext
    const captureProof = waitingSource?.inputContextCaptureProof ?? authority?.inputContextCaptureProof
    const capturedImages = waitingSource?.inputImages ?? authority?.inputImages
    const capturedProfile = waitingSource?.authorProfile ?? authority?.authorProfile
    const authored: AgentPromptMessageContent = platformNotification ? { systemContext: platformNotification.wire, a2aNotificationId: platformNotification.notificationId } : {
      ...(!input.admissionIntent && authority?.focusTask ? { focusTask: authority.focusTask } : {}),
      ...(!authorAgentSessionId && !authority?.externalAuthor && input.authorHuman === true && capturedProfile ? { authorProfile: capturedProfile } : {}),
      ...(capturedImages === undefined ? {} : { inputImages: capturedImages }),
      ...(inputContext ? { inputContext, inputContextSource: waitingSource?.inputContextSource ?? authority?.inputContextSource ?? 'caller-declared',
        ...(captureProof ? { inputContextCaptureProof: captureProof } : {}) } : {}),
      ...(questionReply ? { questionReply: structuredClone(questionReply) } : {}),
      ...(content.trim() ? { userContent: content } : {}),
      ...(systemContext ? { systemContext } : {}),
      ...(authorAgentSessionId ? { authorAgentSessionId } : authority?.externalAuthor ? { authorExternal: structuredClone(authority.externalAuthor) } : input.authorHuman === true ? { authorHuman: true } : {}),
      ...(input.sourceDevice ? { sourceDevice: normalizeOperationDevice(input.sourceDevice) } : {}),
      sourceChannel: normalizeMessageChannel(input.sourceChannel ?? 'api')
    }
    // Ordinary prompt retries must still submit the same explicit body, note
    // and provenance. A text envelope never supplies those producer facts.
    const retainWire = frozen && (producer === 'message' || isDeepStrictEqual(frozen.message, authored))
    const outbound = retainWire ? frozen.prompt : messageSource?.promptWire ?? waitingSource?.promptWire ?? composed.text
    const message = producer === 'message' && frozen?.message ? frozen.message : authored
    const operationId = safeId(input.operationId, 'Agent prompt operation id')
    // 握手绝不做发 prompt 的前置门。这里不是生命周期路径——run 早就活着，用户此刻正在提交。
    // 而 `[?u` 是 codex 一次性的启动输出，对一个几分钟前启动的 run 早已不可达，于是一旦拦在
    // 这里，**那个 run 之后的每一条 prompt 都被永久挡住**。栅栏起点由 daemon 的权威
    // acceptedInputBytes 兜底（submitInputPlan 本来就这么取），不依赖握手是否完成。
    const session = this.requireAgentSession(input.agentSessionId)
    const admissionIntent: AgentPromptAdmissionIntent = input.admissionIntent === undefined
      ? { kind: 'exact-condition', condition: validateAgentPromptCondition(input) }
      : validateAgentPromptAdmissionIntent({ ...input.admissionIntent, expectedRun: input.expectedRun, ...optionalInputEpoch(input.inputEpoch) })
    const expectedRun = admissionIntent.kind === 'exact-condition' ? admissionIntent.condition.expectedRun : admissionIntent.expectedRun
    if (!sameRun(session.run, expectedRun)) {
      throw new AgentMuxError('Agent Session changed before prompt submission.', 'STALE_AGENT_SESSION')
    }
    const inputKey: AgentPromptInputKey = inputControl?.deliveryKey ?? (producer === 'prompt'
      ? { kind: producer, agentSessionId: session.agentSessionId, expectedRun, submissionId: operationId }
      : { kind: producer, agentSessionId: session.agentSessionId, expectedRun, messageId: operationId })
    const provider = this.providers.get(session.providerId)
    const condition = admissionIntent.kind === 'exact-condition' ? admissionIntent.condition : admissionIntent
    const assertCurrentSubmission = (current: AgentMuxAgentSession): void => {
      assertAgentInputEpoch(current, input)
      assertSession?.(current)
      const nativeIdle = platformNotification?.mode === 'idle' && platformNotification.idle?.nativeEvidence !== undefined
      if (input.expectedCompletionId === undefined && input.expectedFutureIntent === undefined && !nativeIdle) return
      const position = this.nativeCurrentActivities.get(current.agentSessionId)
      if (position?.runId !== current.run.runId) return
      const activity = this.projectCurrentActivity(current)
      const initialFutureIdle = input.expectedFutureIntent !== undefined && current.semanticStatus?.state !== 'done' && agentTurnEndEvidence(current) === undefined
      if (nativeIdle || initialFutureIdle ? activity?.state === 'active' : !activity || activity.state !== 'idle' || activity.nativeTurnId !== current.semanticStatus?.nativeTurnId) {
        throw new AgentMuxError('Current native activity does not confirm the original automatic input boundary. The saved message and manual input remain available.',
          input.expectedCompletionId === undefined ? 'AGENT_TURN_END_UNCONFIRMED' : 'AGENT_COMPLETION_CHANGED')
      }
    }
    if (admissionIntent.kind === 'manual-actor') this.assertTerminalInputCarrier(session)
    const managedPlan = this.managedAcpPromptPlan(provider, session)
    const savedCarrier = inputControl?.handoff?.carrier
    if (managedPlan && savedCarrier && (savedCarrier.kind !== 'native' || savedCarrier.plan.operation !== 'submit')) throw new AgentMuxError(
      'The original input has another frozen carrier.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
    const ordinaryPlan = savedCarrier && savedCarrier.kind !== 'launch' ? savedCarrier.plan : managedPlan ?? provider.planPromptInput(outbound,
      admissionIntent.kind === 'manual-actor' ? { currentTerminal: true } : admissionIntent.kind === 'session-conversation' || input.execution === undefined ? undefined : { execution: input.execution })
    const retainedQualification = inputControl?.handoff?.carrier.kind === 'pty' ? inputControl.handoff.carrier.qualification : undefined
    const qualifyTransport = retainedQualification !== undefined || admissionIntent.kind === 'exact-condition' && input.execution === 'immediate' &&
      provider.catalog.capabilities.promptExecution?.immediate === 'interrupt-before-input'
    const protocolInput: AgentPromptProtocolInputBoundary = {
      trackTerminalReplies: admissionIntent.kind !== 'manual-actor' || qualifyTransport, invalid: false
    }
    let releasePreparationObservation: ((next?: AbortController) => void) | undefined
    let preparationStarted = false
    let transportQualification: AgentPromptTransportQualification | undefined
    try {
      stage('transport-preparation')
      const preparationMs = 40_000
      const deadline = Date.now() + preparationMs
      transportQualification = qualifyTransport
        ? await this.observeAgentInputPreparation(session, preparationMs, async signal => {
        const run = await this.requireCurrentAgentRun(session)
        return await this.promptSubmission.qualifyInputTransport(session, run, operationId, outbound, signal,
          () => { preparationStarted = true }, deadline, retainedQualification ? { inputByte: retainedQualification.inputByte, nativeSourceId: retainedQualification.nativeSourceId } : input.preparationRetry)
      }, input.signal, protocolInput, release => { releasePreparationObservation = release }) : undefined
    } catch (error) {
      releasePreparationObservation?.()
      if (preparationStarted) throw promptPreparationFailure(error)
      throw error
    }
    try {
      if (transportQualification) protocolInput.origin = { inputByte: transportQualification.inputByte, processId: transportQualification.processId }
      protocolInput.preclaim = {
        interruption: new Error('Read-only input preparation yielded for its terminal protocol ACK.'), claimStarted: false,
        ...(transportQualification ? { observation: { phase: 'input-lane', phaseEnteredAt: Date.now(), lastCompletedPhase: null,
          lastPhaseCompletedAt: null, deadline: transportQualification.deadline, pane: null } } : {})
      }
      let delivered: AgentPromptMessageContent | undefined
      for (;;) {
        const renderObservation = new AbortController()
        try {
          stage('input-coordination')
          delivered = await this.serializeAgentInput(session, async (current, run, diagnostic) => {
            const savedMessage = input.expectedFutureIntent ? (await this.store.readFuturePromptIntent(current.agentSessionId, input.expectedFutureIntent.intentId))?.message : undefined
            // Timer transport is not the producer. Inherit only the original saved
            // authenticated source; retain this request's exact content for admission.
            const admittedMessage = input.expectedFutureIntent ? {
              ...(message.userContent ? { userContent: message.userContent } : {}), ...(message.systemContext ? { systemContext: message.systemContext } : {}),
              ...(savedMessage?.authorAgentSessionId ? { authorAgentSessionId: savedMessage.authorAgentSessionId } : {}),
              ...(savedMessage?.sourceDevice ? { sourceDevice: savedMessage.sourceDevice } : {})
            } : message
            return await this.promptSubmission.submitInputPlan(current, run, operationId, outbound, ordinaryPlan, condition,
              input.expectedCompletionId, input.signal, input.allowUncertainTurn, renderObservation.signal, input.expectedInputByte, admittedMessage, input.execution, input.expectedFutureIntent, assertCurrentSubmission, transportQualification,
              inputKey,
              { ...(authority ? { authority } : {}), ...inputControl,
                // Historical asynchronous answers are new native input, not a live
                // callback or steer. The original thread owns idle queue dispatch.
                ...(questionReply ? { requiredNativeSource: questionReply.source, nativeIdleOnly: true as const } : {}),
                ...(platformNotification?.mode === 'idle' ? { idleOnly: platformNotification.idle! } : {}) }, diagnostic, protocolInput)
          }, { kind: 'semantic', bytes: null, work: 'prompt-submit' }, { renderObservation, protocolInput,
            onQueued: releasePreparationObservation, retainPreclaimYield: release => { releasePreparationObservation = release },
            preclaimDeadline: transportQualification?.deadline, preclaimSignal: input.signal })
          break
        } catch (error) {
          const preclaim = protocolInput.preclaim
          if (!preclaim || preclaim.claimStarted || error !== preclaim.interruption ||
              renderObservation.signal.reason !== preclaim.interruption) throw error
          if (input.signal?.aborted || transportQualification && Date.now() >= transportQualification.deadline) throw promptPreparationFailure(input.signal?.reason ?? error)
          // The next lane queues behind the original raw ACK, preserving the same
          // observation/key. Ordinary input gains no new qualification or deadline.
          if (!transportQualification) continue
          try {
            const current = await this.observeAgentInputPreparation(session,
              Math.max(1, transportQualification.deadline - Date.now()), async signal => {
                const current = await this.registry.refresh(session.agentSessionId, session.run)
                signal.throwIfAborted()
                return current
              }, input.signal, protocolInput, release => {
                releasePreparationObservation?.()
                releasePreparationObservation = release
              })
            if (!sameRun(current.run, session.run) || current.promptCompletionAdmission?.submissionId === operationId ||
                current.terminalPromptSubmission?.submissionId === operationId ||
                'afterSubmissionId' in condition && (current.promptCompletionAdmission === undefined ? null : current.promptCompletionAdmission.submissionId) !== condition.afterSubmissionId) {
              throw new AgentMuxError('The original request changed while its protocol ACK was pending.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
            }
          } catch (error) {
            if (error === preclaim.interruption) continue
            throw promptPreparationFailure(error)
          }
          // Queue behind that protocol operation, retaining this invocation's original
          // ACK boundary and deadline. No qualification or message is recreated.
        }
      }
      if (delivered === undefined) throw new AgentMuxError('Original message source facts are unconfirmed; the Agent and original Input are kept.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
      stage('receipt')
      const automatic = input.expectedCompletionId !== undefined || input.expectedFutureIntent !== undefined
      const declaredTrigger = automatic && delivered.systemContext ? readAmuxTriggerNote(delivered.systemContext)?.kind : undefined
      await this.recordPromptMessageAfterSideEffect(session, operationId, 'Prompt', delivered, 'complete', inputControl?.sourceKey ?? inputKey, undefined, declaredTrigger)
    } finally { releasePreparationObservation?.() }
  }

  /** Persist the original creation transport, without turning missing receipts into another Input. */
  private async recordInitialMessageDelivery(session: AgentMuxAgentSession, envelope: AgentMuxMessageEnvelope, confirmed: boolean, originalCreation = true): Promise<void> {
    try {
      await this.messageQueue.preparePrompt(envelope.messageId, async () => {
        if (!originalCreation) throw new AgentMuxError('The original initial message Run binding is unconfirmed; recovery cannot substitute the current Run.', 'AGENT_MESSAGE_INITIAL_RUN_UNCONFIRMED')
        return agentPromptCondition(session)
      })
      if (confirmed) await this.messageQueue.recordDelivery(envelope.messageId, 'delivered')
      else await this.messageQueue.recordDeliveryIssue(envelope.messageId,
        'Initial message delivery is unconfirmed. Read the original Agent response; this creation will not resend it.')
    } catch (error) {
      this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
        code: 'AGENT_MESSAGE_RECEIPT_UNCONFIRMED',
        message: `Agent continues, but saving the initial message delivery receipt is unconfirmed. Inspect the original message and Agent response before recovery. ${error instanceof Error ? error.message : String(error)}`,
        evidence: { source: 'user', observedAt: Date.now(), run: session.run } })
    }
  }

  /** Authenticate original participants without loading opaque bodies or depending on historical Runs. */
  private async messageNotificationAuthority(originals: Awaited<ReturnType<DurableAgentMuxMessageQueue['readNotificationMessages']>>,
    caller?: { agentSessionId: string; capability: string }): Promise<import('./prompt-submission.js').AgentPromptInputAuthority | undefined> {
    if (!caller) return undefined
    const sender = await this.currentStoredAgentSession(caller.agentSessionId)
    this.resolveMessageAuthor(caller.capability, caller.agentSessionId, sender)
    if (originals.some(original => !original || original.senderSessionId !== caller.agentSessionId && original.recipientSessionId !== caller.agentSessionId)) throw new AgentMuxError(
      'Only an original participant of every selected message can notify or inspect these references.', 'MESSAGE_PARTICIPANT_MISMATCH')
    const binding = Object.freeze({ agentSessionId: sender.agentSessionId, workspacePath: sender.workspacePath,
      runId: sender.run.runId, capabilityHash: sender.capabilityHash ?? '' })
    return { binding, assertCurrent: () => this.assertCurrentMessageReader(caller.capability, caller.agentSessionId, sender.run) }
  }

  /** An explicit participant or trusted Host action, with its own original input identity. */
  async notifyMessages(input: { operationId: string; messageIds: readonly string[]; inputEpoch?:string; caller?: { agentSessionId: string; capability: string } }, context?: AgentInputCallContext): Promise<{
    notification: AgentMuxMessageNotification; input: import('./types.js').AgentPromptSubmissionRecord | null
  }> {
    context?.requestSignal?.throwIfAborted(); await context?.assertCurrent?.()
    if (!Array.isArray(input.messageIds) || !input.messageIds.length || input.messageIds.length > 100 || new Set(input.messageIds).size !== input.messageIds.length) throw new AgentMuxError(
      'Select one to one hundred distinct original Inbox message IDs.', 'INVALID_A2A_NOTIFICATION')
    const originals = await this.messageQueue.readNotificationMessages(input.messageIds)
    const authority = await this.messageNotificationAuthority(originals, input.caller)
    const first = originals[0]
    if (!first?.recipientSessionId || originals.some(original => !original || original.deliveryMode !== 'reference' ||
        original.recipientSessionId !== first.recipientSessionId)) throw new AgentMuxError(
      'The selected Inbox messages must belong to the same durable recipient Session.', 'MESSAGE_RECIPIENT_MISMATCH')
    const retained = await this.messageQueue.readNotification(input.operationId)
    let notification: AgentMuxMessageNotification | null = retained
    if (retained && (retained.mode !== 'steer' || !isDeepStrictEqual(retained.messageIds, input.messageIds) ||
        retained.key.agentSessionId !== first.recipientSessionId)) throw new AgentMuxError(
      'The original notification action already names another target or reference set.', 'A2A_NOTIFICATION_CONFLICT')
    if (!notification) {
      const session = await this.currentStoredAgentSession(first.recipientSessionId)
      assertAgentInputEpoch(session,input)
      notification = await this.messageQueue.prepareNotification({ notificationId: safeId(input.operationId, 'Notification operation ID'),
        agentSessionId: session.agentSessionId, condition: agentPromptCondition(session), messageIds: input.messageIds,
        originalInputAbsent: async () => !await this.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: session.agentSessionId,
          expectedRun: session.run, submissionId: input.operationId }) })
    }
    if (!notification) throw new AgentMuxError('No original Inbox references were selected.', 'MESSAGE_NOT_FOUND')
    await this.submitMessageNotification(notification, context, authority)
    return { notification: (await this.messageQueue.readNotification(notification.notificationId))!, input: await this.inspectAgentPromptSubmission(notification.key) }
  }

  /** Read only this original notification and its producer-qualified input, without preparing or dispatching. */
  async inspectMessageNotification(input: { operationId: string; caller?: { agentSessionId: string; capability: string } }): Promise<{
    notification: AgentMuxMessageNotification | null; inputOrigin: import('./agent-input-conversation.js').AgentInputJournalCut | null; input: import('./types.js').AgentPromptSubmissionRecord | null
  }> {
    const notification = await this.messageQueue.readNotification(safeId(input.operationId, 'Notification operation ID'))
    if (notification?.moteObservation && input.caller) {
      const observation = await this.messageQueue.readMoteInputObservation(notification.moteObservation.id)
      await this.authorizeAgentCaller(input.caller.capability,input.caller.agentSessionId)
      if (!observation?.binding || input.caller.agentSessionId !== moteInputMember(observation.origin) && (observation.binding.primary.hostId !== 'local' || input.caller.agentSessionId !== observation.binding.primary.agentSessionId)) throw new AgentMuxError('Only an original member or primary may inspect this coordination notification.', 'MESSAGE_PARTICIPANT_MISMATCH')
    } else await this.messageNotificationAuthority(notification ? await this.messageQueue.readNotificationMessages(notification.messageIds) : [], input.caller)
    if (!notification) return { notification: null, inputOrigin: null, input: null }
    const inputOrigin = await this.messageQueue.readConversationInputOrigin(notification.key)
    const record = await this.inspectAgentPromptSubmission(notification.key)
    if (record && !isMessageNotificationInput(notification, record)) throw new AgentMuxError(
      'Another original input owns this notification identity. Its outcome cannot sign the Inbox notification.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    if (!record || notification.state === 'submitted') return { notification, inputOrigin, input: record }
    const submitted = record.admission?.acknowledged === true || record.terminalPromptSubmission?.submit.acknowledged === true
    const notApplied = agentPromptNotApplied({ run: record.run,
      ...(record.admission ? { promptCompletionAdmission: record.admission } : {}),
      ...(record.terminalPromptSubmission ? { terminalPromptSubmission: record.terminalPromptSubmission } : {}) }) !== undefined
    if (!submitted && !notApplied) return { notification, inputOrigin, input: record }
    const { reason: _reason, resultRecordedAt, ...original } = notification
    const state = submitted ? 'submitted' : 'not-applied'
    return { notification: { ...original, state,
      ...(notification.state === state && resultRecordedAt !== undefined ? { resultRecordedAt } : {}),
      ...(submitted ? {} : { reason: 'The original input owner confirmed this whole notification input was not applied.' }) }, inputOrigin, input: record }
  }

  private async submitMessageNotification(notice: AgentMuxMessageNotification, context?: AgentInputCallContext,
    authority?: import('./prompt-submission.js').AgentPromptInputAuthority): Promise<void> {
    if (notice.state === 'submitted' || notice.state === 'not-applied') return
    const inspect = () => this.inspectAgentPromptSubmission(notice.key)
    const submitted = (record: import('./types.js').AgentPromptSubmissionRecord | null) => isMessageNotificationInput(notice, record) &&
      (record.admission?.acknowledged === true || record.terminalPromptSubmission?.submit.acknowledged === true)
    const original = await inspect()
    if (original && !isMessageNotificationInput(notice, original)) throw new AgentMuxError(
      'Another original input owns this notification identity. Its outcome cannot sign the Inbox notification.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    if (submitted(original)) { await this.messageQueue.recordNotificationResult(notice.notificationId, 'submitted'); return }
    const notApplied = (record: import('./types.js').AgentPromptSubmissionRecord | null) => isMessageNotificationInput(notice, record) &&
      agentPromptNotApplied({ run: record.run, ...(record.admission ? { promptCompletionAdmission: record.admission } : {}),
        ...(record.terminalPromptSubmission ? { terminalPromptSubmission: record.terminalPromptSubmission } : {}) }) !== undefined
    if (notApplied(original)) { await this.messageQueue.recordNotificationResult(notice.notificationId, 'not-applied', 'The original input owner confirmed this whole notification input was not applied.'); return }
    // Unknown claims are observation-only, including after reopening this Client.
    if (notice.state === 'unconfirmed' || original) {
      if (notice.state !== 'unconfirmed') await this.messageQueue.recordNotificationResult(notice.notificationId, 'unconfirmed', 'The original notification input has an unresolved admission. Keep its input key; do not send a replacement.')
      return
    }
    try {
      const base = { agentSessionId: notice.key.agentSessionId, operationId: notice.notificationId,
        prompt: notice.wire, ...(context?.requestSignal ? { signal: context.requestSignal } : {}) }
      const input: AgentMuxAgentPromptInput = notice.mode === 'idle'
        ? { ...base, ...notice.condition, execution: 'default', ...(notice.idle!.completionId === undefined ? {} : { expectedCompletionId: notice.idle!.completionId }), expectedInputByte: notice.idle!.inputByte }
        : { ...base, expectedRun: notice.key.expectedRun, ...optionalInputEpoch(notice.condition.inputEpoch), admissionIntent: { kind: 'manual-actor' }, execution: 'immediate' }
      await this.submitPromptInternal(input, undefined, undefined, undefined, this.inputCallAuthority(authority, context), 'prompt', undefined, undefined, notice)
      const receipt = await inspect()
      if (submitted(receipt)) await this.messageQueue.recordNotificationResult(notice.notificationId, 'submitted')
      else await this.messageQueue.recordNotificationResult(notice.notificationId, 'unconfirmed', 'The original input owner has not confirmed notification admission.')
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const receipt = await inspect()
      if (submitted(receipt)) { await this.messageQueue.recordNotificationResult(notice.notificationId, 'submitted'); return }
      const retired = await this.messageQueue.retireNotificationBeforeInput(notice.notificationId, async () => {
        const record = await inspect()
        return record === null || notApplied(record)
      }, reason)
      if (!retired) await this.messageQueue.recordNotificationResult(notice.notificationId, 'unconfirmed', reason)
      this.publisher.publish({ type: 'agent-error', agentSessionId: notice.key.agentSessionId, code: 'A2A_NOTIFICATION_UNCONFIRMED',
        message: `The original Inbox is retained. Notification ${notice.notificationId}: ${reason}`,
        evidence: { source: 'agentmux', run: notice.key.expectedRun, observedAt: Date.now() } })
    }
  }

  /** Original local message admission for the already authenticated RPC producer. */
  async appendAgentMessage(input: Parameters<DurableAgentMuxMessageQueue['append']>[0],
    intent?: AgentPromptAdmissionIntent): ReturnType<DurableAgentMuxMessageQueue['append']> {
    return await this.messageQueue.append(input, intent ? { admissionIntent: intent } : undefined)
  }

  /** In-process continuation for an authenticated publication already committed by the private Thread owner. */
  async enqueuePublishedMoteReport(input: { messageId: string; threadId: string; assignmentMessageId: string; replyMessageId: string;
    senderSessionId: string; senderRunId: string; recipientSessionId: string; text: string; createdAt: number },
    assertCurrent: () => Promise<void>): Promise<AgentMuxMessageReadView> {
    const { messageId, threadId, assignmentMessageId, replyMessageId, senderSessionId, senderRunId, recipientSessionId } = input
    const sender = await this.currentStoredAgentSession(senderSessionId)
    const recipient = await this.currentStoredAgentSession(recipientSessionId)
    if (sender.hostId !== 'local' || recipient.hostId !== 'local' || ![...sessionSemanticResumeSourceRuns(sender),
      ...sender.retiredRuns.map(run => run.runId)].includes(senderRunId)) throw new AgentMuxError(
      'The published private report cannot be matched to its original local Agent Run.', 'MESSAGE_SENDER_MISMATCH')
    await assertCurrent()
    const envelope: AgentMuxMessageEnvelope = { schema: 'agentmux.a2a.v1', messageId, operationId: `${messageId}-enqueue`, createdAt: input.createdAt,
      sender: { kind: 'agent-session', agentSessionId: senderSessionId }, recipient: { kind: 'agent-session', agentSessionId: recipientSessionId },
      senderSessionId, senderRunId, recipientSessionId, recipientRunId: recipient.run.runId, threadId, correlationId: assignmentMessageId,
      workspaceId: null, replyTo: null, body: input.text,
      application: { schema: 'amux.mote.private-report.v1', data: { assignmentMessageId, replyMessageId } } }
    await this.messageQueue.append({ ...envelope, execution: 'default', sourceChannel: 'agent-message' }, { deliveryMode: 'reference', reauthorize: async () => {
      if ((await this.currentStoredAgentSession(recipientSessionId)).run.runId !== recipient.run.runId) throw new AgentMuxError(
        'The coordinating Main Run changed before the report was queued.', 'MESSAGE_RECIPIENT_MISMATCH')
    } })
    this.messageNotifications.saved(recipientSessionId)
    return (await this.readMessage({ messageId }))!
  }

  private async assertNewAgentInputRun(agentSessionId: string, runId: string, originalClaim?: () => Promise<boolean>): Promise<void> {
    const lifecycle = await this.store.readLifecycleReservation(agentSessionId)
    const retired = lifecycle ? null : await this.store.readRetiredAgentSession(agentSessionId)
    if ((lifecycle?.kind === 'stop' && lifecycle.expectedRun.runId === runId || retired?.run.runId === runId && retired.stop) &&
        !await originalClaim?.()) throw new AgentMuxError(
      'A Stop was already admitted for this exact Run. No new input was submitted. Inspect the original Run and operation.',
      'AGENT_INPUT_RUN_STOPPING', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
  }

  async submitAgentMessage(input: AgentMuxAgentMessageInput, context?: AgentInputCallContext): Promise<void | AgentInputSubmissionReceipt> {
    context?.requestSignal?.throwIfAborted()
    if (input.scope !== undefined && (input.scope !== 'ensure-custody' || input.execution !== 'immediate' ||
        input.admissionIntent === undefined || validateAgentPromptAdmissionIntent(input.admissionIntent).kind === 'exact-condition')) {
      throw new AgentMuxError('Ensuring original message custody requires a controlled immediate input and its original first waiting generation.', 'INVALID_AGENT_PROMPT')
    }
    input = { ...input, ...(input.caller ? { caller: { ...input.caller } } : {}) }
    const waitingRef = (entry: AgentInputJournalEntry): AgentInputWaitRef => input.scope === 'ensure-custody'
      ? { key: entry.intent.key, waitGeneration: 1 } : entry.control.ref
    const envelope = validateAgentMuxMessageEnvelope(input.envelope)
    const retained = await this.messageQueue.readByMessageId(envelope.messageId) ?? await this.messageQueue.readByOperationId(envelope.operationId)
    if (envelope.sender.kind === 'agent-session' && (retained ? retained.deliveryMode === 'reference' : input.execution !== 'immediate')) {
      if (input.execution === 'immediate' || input.admissionIntent !== undefined) throw new AgentMuxError(
        'The original Inbox intake cannot be changed into direct input. Use message.notify for its retained references.', 'AGENT_PROMPT_OPERATION_CONFLICT', undefined,
        { disposition: 'not_applied', confirmedInputBytes: 0 })
      if (!input.caller?.capability || envelope.recipientSessionId !== input.agentSessionId || envelope.recipient.kind !== 'agent-session' ||
          envelope.recipient.agentSessionId !== input.agentSessionId) throw new AgentMuxError('The original managed message author or recipient is invalid.', 'MESSAGE_SENDER_MISMATCH')
      const reauthorize = async () => {
        context?.requestSignal?.throwIfAborted()
        await this.messageAuthorBinding({ capability: input.caller!.capability, callerAgentSessionId: input.caller!.agentSessionId,
          senderAgentSessionId: envelope.sender.kind === 'agent-session' ? envelope.sender.agentSessionId : null,
          senderSessionId: envelope.senderSessionId, senderRunId: envelope.senderRunId,
          recipientSessionId: envelope.recipientSessionId, recipientRunId: envelope.recipientRunId })
        await context?.assertCurrent?.()
      }
      await reauthorize()
      await this.messageQueue.append({ ...envelope, execution: 'default', sourceChannel: normalizeMessageChannel(input.sourceChannel ?? 'agent-message'),
        ...(input.sourceDevice ? { sourceDevice: normalizeOperationDevice(input.sourceDevice) } : {}) }, { deliveryMode: 'reference', reauthorize })
      this.messageNotifications.saved(input.agentSessionId)
      return
    }
    const admissionIntent: AgentPromptAdmissionIntent = input.admissionIntent === undefined
      ? { kind: 'exact-condition', condition: validateAgentPromptCondition(input.condition) }
      : validateAgentPromptAdmissionIntent(input.admissionIntent)
    if (admissionIntent.kind !== 'exact-condition' && (Object.hasOwn(input, 'condition') || input.execution !== 'immediate')) throw new AgentMuxError('Manual message input cannot replace a caller condition.', 'INVALID_AGENT_PROMPT')
    const expectedRun = admissionIntent.kind === 'exact-condition' ? admissionIntent.condition.expectedRun : admissionIntent.expectedRun
    if (admissionIntent.kind === 'exact-condition') this.requireConnected()
    const sourceChannel = normalizeMessageChannel(input.sourceChannel ?? 'agent-message')
    const sourceDevice = input.sourceDevice === undefined ? undefined : normalizeOperationDevice(input.sourceDevice)
    if (envelope.recipient.kind !== 'agent-session' || envelope.recipient.agentSessionId !== input.agentSessionId ||
      envelope.recipientSessionId !== input.agentSessionId ||
      envelope.recipientRunId !== null && envelope.recipientRunId !== expectedRun.runId) {
      throw new AgentMuxError('Message recipient does not match its exact prompt intent.', 'MESSAGE_RECIPIENT_MISMATCH')
    }
    // An exact controlled request can already belong to the original input
    // owner even when today's Run or external authorization cannot be observed.
    // Reuse the same read scope as inspect; fresh authority still owns advancement.
    if (retained && admissionIntent.kind !== 'exact-condition') {
      if (envelope.sender.kind === 'external' && retained.envelope.operationId !== envelope.operationId) throw new AgentMuxError('This external input names another original operation.', 'MESSAGE_ID_CONFLICT')
      const original = await this.messageQueue.append({ ...envelope, sourceChannel, ...(sourceDevice ? { sourceDevice } : {}), admissionIntent, execution: 'immediate' })
      if (!original.input) throw new AgentMuxError('The retained message has no original controlled input contract. Inspect its original claim; it cannot be submitted again.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
      await this.assertInputWaitingAuthor(original.input.intent, input.caller)
      const receipt = (await this.inspectAgentInput({ key: original.input.intent.key }, input.caller))!
      // An explicit resubmission may wake its current enabled generation. A lost
      // firstsave action only ensures the original first generation's custody.
      void this.rejoinAgentInputWaiting({ ref: waitingRef(original.input), scope: 'wake-only', ...(input.caller ? { caller: input.caller } : {}) }, context).catch(error => {
        this.publisher.publish({ type: 'agent-error', agentSessionId: input.agentSessionId, code: 'AGENT_INPUT_WAIT_RECOVERY_UNCONFIRMED',
          message: error instanceof Error ? error.message : String(error), failure: deliveryFailure(error), evidence: { source: 'agentmux', observedAt: Date.now(), run: receipt.key.expectedRun } })
      })
      return receipt
    }
    let authorAgentSessionId: string | undefined
    let authority: import('./prompt-submission.js').AgentPromptInputAuthority | undefined
    if (envelope.sender.kind === 'agent-session') {
      if (!input.caller?.capability) throw new AgentMuxError('Managed message capability is required.', 'AGENT_CAPABILITY_INVALID')
      const authorInput = { capability: input.caller.capability, callerAgentSessionId: input.caller.agentSessionId,
        senderAgentSessionId: envelope.sender.agentSessionId, senderSessionId: envelope.senderSessionId,
        senderRunId: envelope.senderRunId, recipientSessionId: envelope.recipientSessionId, recipientRunId: envelope.recipientRunId }
      authority = await this.messageInputAuthority(authorInput)
      authorAgentSessionId = envelope.senderSessionId!
    } else if (input.caller || envelope.senderSessionId !== null || envelope.senderRunId !== null) {
      throw new AgentMuxError('Local ingress cannot claim an Agent author.', 'MESSAGE_SENDER_MISMATCH')
    }
    if (envelope.sender.kind === 'external') authority = await this.externalMessageAuthority(envelope, context, admissionIntent)
    authority = this.inputCallAuthority(authority, context)
    const recipient = await this.currentStoredAgentSession(input.agentSessionId)
    const mayContinue = envelope.sender.kind === 'external' && admissionIntent.kind !== 'exact-condition' ||
      envelope.sender.kind === 'human' && admissionIntent.kind === 'manual-actor'
    const recovered = !sameRun(recipient.run, expectedRun) && mayContinue
      ? originalInputResumeEnvironment(recipient, expectedRun.runId) : undefined
    if (!sameRun(recipient.run, expectedRun) && !recovered) throw new AgentMuxError('The original message Run changed and its original input environment is unconfirmed. Its retained request was not retargeted.', 'STALE_AGENT_SESSION')
    const key = { kind: 'message' as const, agentSessionId: input.agentSessionId, expectedRun, messageId: envelope.messageId }
    const claimKeys = recovered ? recovered.runs.map(runId => ({ ...key, expectedRun: { runId } })) : [key]
    const claimsAbsent = async () => {
      for (const alias of claimKeys) if (await this.inspectAgentPromptSubmission(alias)) return false
      return true
    }
    const originalAdmission = admissionIntent.kind !== 'exact-condition' ? !await claimsAbsent() : false
    const queued = await this.messageQueue.append({ ...envelope,
      sourceChannel, ...(sourceDevice ? { sourceDevice } : {}),
      ...(admissionIntent.kind !== 'exact-condition' ? { admissionIntent } : {}),
      ...(input.execution === undefined ? {} : { execution: input.execution }) },
      admissionIntent.kind !== 'exact-condition' && !originalAdmission ? { inputEnvironment: recovered?.environment ?? this.inputSavedEnvironment(recipient),
        originalClaimAbsent: claimsAbsent, ...(input.conversationKind === undefined ? {} : { conversationKind: input.conversationKind }), ...(input.moteReply ? { moteReply: input.moteReply } : {}) } : undefined)
    if (admissionIntent.kind === 'exact-condition' && queued.promptCondition &&
        !isDeepStrictEqual(queued.promptCondition, admissionIntent.condition)) throw new AgentMuxError(
      'The caller condition conflicts with the original saved message condition.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    if (queued.input) {
      if (admissionIntent.kind === 'exact-condition') throw new AgentMuxError('The caller condition cannot replace the original controlled manual input.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      const original = await this.inputWaitingPrompt(queued.input.intent, input.caller, context)
      const waitingAuthority = this.inputCallAuthority(original.authority, context)
      return await this.acceptInputWaiting(waitingRef(queued.input), original.input, {
        ...(original.authorAgentSessionId ? { authorAgentSessionId: original.authorAgentSessionId } : {}),
        ...(waitingAuthority ? { authority: waitingAuthority } : {}),
        messageContinuation: Boolean(original.authority?.externalAuthor || original.localHumanMessage),
        committed: queued.input
      })
    }
    if (admissionIntent.kind !== 'exact-condition') throw new AgentMuxError('The original controlled input could not be confirmed. Its message and historical claims are retained; no legacy direct dispatch was started.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
    if (['delivered', 'accepted', 'replied'].includes(queued.delivery.state)) return
    if (queued.delivery.state !== 'queued') throw new AgentMuxError('This message has a final delivery outcome.', 'AGENT_DELIVERY_STATE_INVALID')
    const originalIntent: AgentPromptAdmissionIntent = queued.admissionIntent ?? {
      kind: 'exact-condition', condition: await this.messageQueue.preparePrompt(envelope.messageId, async () => {
        if (admissionIntent.kind !== 'exact-condition') throw new AgentMuxError('The original message intent is unconfirmed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
        return admissionIntent.condition
      }) }
    this.requireConnected()
    const promptInput = { agentSessionId: input.agentSessionId,
      operationId: envelope.messageId, prompt: renderAgentMuxMessageEnvelope(envelope), allowUncertainTurn: true,
      ...(queued.sourceChannel ? { sourceChannel: queued.sourceChannel } : {}), ...(queued.sourceDevice ? { sourceDevice: queued.sourceDevice } : {}) }
    const submission: AgentMuxAgentPromptInput = originalIntent.kind !== 'exact-condition'
      ? { ...promptInput, expectedRun: originalIntent.expectedRun, ...optionalInputEpoch(originalIntent.inputEpoch), admissionIntent: (() => { const { expectedRun: _run, inputEpoch: _epoch, ...target } = originalIntent; return target })(), execution: 'immediate' }
      : { ...promptInput, ...originalIntent.condition, execution: input.execution ?? 'default' }
    await this.submitPromptInternal(submission, authorAgentSessionId,
      undefined, undefined, authority, 'message')
    await this.messageQueue.recordDelivery(envelope.messageId, 'delivered')
  }

  /** Read the exact original response without dispatching or requiring its Run to remain current. */
  async inspectAgentInteractionOperation(input: { agentSessionId: string; operationId: string }): Promise<AgentMuxInteractionOperationReceipt | null> {
    let session: AgentMuxStoredAgentSession | null = null
    await this.registry.readMetadata(input.agentSessionId, value => { session = value })
    if (!session) {
      const retired = await this.store.readRetiredAgentSession(input.agentSessionId)
      if (!retired || retired.recordDeletion) throw new AgentMuxError('The original Agent Session is unavailable.', 'UNKNOWN_AGENT_SESSION')
      return structuredClone(retired.interactionOperations?.[input.operationId] ?? null)
    }
    const current = session as AgentMuxStoredAgentSession
    const receipt = current.interactionOperations?.[input.operationId]
    if (!receipt) return null
    const pending = current.pendingInteraction
    const original = pending && [pending.request, ...(pending.additionalRequests ?? [])].find(request =>
      isDeepStrictEqual(agentInteractionRequestTarget(request), agentInteractionRequestTarget(receipt.expectedRequest)))
    const hook = original?.kind === 'permission' ? original.permissionHook?.response : undefined
    const response = pending?.response?.operationId === input.operationId ? pending.response : undefined
    return structuredClone({ ...receipt,
      ...(hook?.delivery === 'connection-written' ? { delivery: 'hook-written' as const } : {}),
      ...(response ? { inputByteRange: response.inputByteRange,
        delivery: response.acknowledged ? 'bytes-accepted' as const : 'unknown' as const } : {}),
      ...(original && pending?.nativeCompleted ? { nativeCompleted: pending.nativeCompleted } : {}) })
  }

  /** A Goal reads only the original Core approvals for its known input recipients. */
  async listAgentGoalApprovals(agentSessionId: string, goalId: string) {
    const active = await this.store.readMetadata(agentSessionId)
    const retired = active ? null : await this.store.readRetiredAgentSession(agentSessionId)
    if (!active && !retired) throw new AgentMuxError('The original approval Session is unavailable.', 'UNKNOWN_AGENT_SESSION')
    const receipts = active?.interactionOperations ?? (retired?.recordDeletion ? undefined : retired?.interactionOperations) ?? {}
    return Object.values(receipts).flatMap(receipt => {
      const view = receipt.goalApproval?.goalId === goalId ? goalApprovalObservation(receipt) : undefined
      return view ? [view] : []
    })
  }

  async respondAgentInteraction(input: AgentMuxAgentInteractionInput, context?: AgentInputCallContext): Promise<AgentMuxInteractionOperationReceipt> {
    const observationId = await this.moteInputs.prepare({kind:'interaction',agentSessionId:input.agentSessionId,runId:input.expectedRun.runId,operationId:input.operationId},input.moteSource,input.authorHuman === true && !input.externalAction)
    try { return await this.respondAgentInteractionOwned(input,context,observationId) }
    finally { if (input.moteSource) this.moteInputs.changed(input.agentSessionId) }
  }
  private async respondAgentInteractionOwned(input: AgentMuxAgentInteractionInput, context?: AgentInputCallContext, observationId?: string): Promise<AgentMuxInteractionOperationReceipt> {
    if (typeof input.operationId !== 'string' || !input.operationId || Buffer.byteLength(input.operationId) > 512 || /[\0\r\n]/u.test(input.operationId)) {
      throw new AgentMuxError('A stable interaction operation ID is required.', 'INVALID_AGENT_INTERACTION_RESPONSE')
    }
    input = { ...input, expectedRequest: normalizeAgentInteractionRequest(input.expectedRequest) }
    if (input.externalAction !== undefined) {
      const identity = parseAgentExternalInteractionAuthor(input.externalAction), originalContext = context
      if (!originalContext?.externalAction ||
          !isDeepStrictEqual(identity, originalContext.externalAction.identity)) {
        throw new AgentMuxError('The original external interaction authority is unavailable. Inspect the retained action; local responses remain available.', 'EXTERNAL_INTERACTION_AUTHORITY_UNCONFIRMED')
      }
      input = { ...input, externalAction: identity }
      const frozen = structuredClone(input)
      context = { ...originalContext, assertCurrent: async () => {
        await originalContext.assertCurrent?.()
        await originalContext.externalAction!.assertCurrent(structuredClone(frozen))
      } }
      await context.assertCurrent!()
    }

    const expected = agentInteractionRequestTarget(input.expectedRequest)
    const response = normalizeAgentInteractionResponse(expected, input.response)
    if (!isDeepStrictEqual(response, input.response)) throw new AgentMuxError('The interaction response contains unknown fields.', 'INVALID_AGENT_INTERACTION_RESPONSE')
    const authority = context?.goalApproval
    const attribution = authority && parseGoalApprovalAttribution({ ...authority, kind: 'explicit-goal-selection', at: Date.now() })
    const matchesApproval = (receipt: AgentMuxInteractionOperationReceipt) => !attribution ||
      receipt.goalApproval !== undefined && isDeepStrictEqual({ ...receipt.goalApproval, at: attribution.at }, attribution)
    const canResumeSavedApproval = (receipt: AgentMuxInteractionOperationReceipt) =>
      Boolean(attribution && receipt.goalApproval && receipt.delivery === 'saved' && !receipt.nativeCompleted)
    if (attribution && (response.kind !== 'permission' || input.externalAction || attribution.inputKey.agentSessionId !== input.agentSessionId ||
        !sameRun(attribution.inputKey.expectedRun, input.expectedRun) || attribution.inputKey.submissionId !== attribution.dispatchOperationId))
      throw new AgentMuxError('The selected Goal input belongs to another original permission target.', 'AGENT_INTERACTION_RESPONSE_CONFLICT')
    const original = await this.inspectAgentInteractionOperation(input)
    if (original) {
      if (!sameRun(original.run, input.expectedRun) || !isDeepStrictEqual(agentInteractionRequestTarget(original.expectedRequest), expected) ||
          !isDeepStrictEqual(original.response, response) || !isDeepStrictEqual(original.externalAction, input.externalAction) || !matchesApproval(original)) throw new AgentMuxError('The original response operation has different content or attribution.', 'AGENT_INTERACTION_RESPONSE_CONFLICT')
      // Only an explicit same-intent caller may join the original recoverable input operation.
      // Inspection and reconnection never turn unknown into a new input attempt.
      const recoverable = original.goalApproval ? canResumeSavedApproval(original)
        : !original.nativeCompleted && (original.delivery === 'saved' || original.delivery === 'unknown' && expected.evidence.source !== 'acp')
      if (!recoverable) return original
    }
    if (attribution) {
      const originalInput = await this.inspectAgentInput({ key: attribution.inputKey })
      if (originalInput?.status !== 'admitted' && originalInput?.status !== 'terminal-confirmed')
        throw new AgentMuxError('The selected Goal Start has no exact confirmed original Core input.', 'CONTROL_UNAVAILABLE')
      await context?.assertCurrent?.()
    }
    const requested = await this.registry.resolveMetadata(input.agentSessionId, 'local', () => context?.requestSignal?.throwIfAborted())
    let send = false
    await this.updateExactAgentSession(input.agentSessionId, input.expectedRun, current => {
      send = false
      const prior = current.interactionOperations?.[input.operationId]
      if (prior && (!sameRun(prior.run, input.expectedRun) || !isDeepStrictEqual(prior.response, response) ||
          !isDeepStrictEqual(agentInteractionRequestTarget(prior.expectedRequest), expected) ||
          !isDeepStrictEqual(prior.externalAction, input.externalAction) || !matchesApproval(prior)))
        throw new AgentMuxError('The original response operation has different content or attribution.', 'AGENT_INTERACTION_RESPONSE_CONFLICT')
      if (prior?.goalApproval && !canResumeSavedApproval(prior)) return current
      const request = [current.pendingInteraction?.request, ...(current.pendingInteraction?.additionalRequests ?? [])].find(candidate => candidate?.id === response.requestId)
      if (!request || request.agentSessionId !== input.agentSessionId || !isDeepStrictEqual(agentInteractionRequestTarget(request), expected) ||
          !sameNativeHandle(current.nativeHandle, requested.nativeHandle)) throw new AgentMuxError('The exact original interaction request changed.', 'UNKNOWN_AGENT_INTERACTION')
      const competing = Object.values(current.interactionOperations ?? {}).find(receipt => sameRun(receipt.run, input.expectedRun) &&
        isDeepStrictEqual(agentInteractionRequestTarget(receipt.expectedRequest), expected) && receipt.operationId !== input.operationId)
      if (competing) throw new AgentMuxError('The original request already has another response operation.', 'AGENT_INTERACTION_RESPONSE_CONFLICT')
      send = true
      if (prior) return current
      return { ...current, interactionOperations: { ...current.interactionOperations, [input.operationId]: {
        operationId: input.operationId, agentSessionId: input.agentSessionId, run: input.expectedRun,
        ...(input.authorHuman === true && !input.externalAction ? {authorHuman:true as const} : {}),
        ...(attribution ? { goalApproval: attribution } : {}),
        ...(observationId ? {moteObservationId:observationId} : {}),
        expectedRequest: structuredClone(expected), response: structuredClone(response),
        ...(input.externalAction ? { externalAction: structuredClone(input.externalAction) } : {}),
        ...(current.nativeHandle ? { nativeHandle: current.nativeHandle } : {}), delivery: 'saved', nativeAdoption: 'unknown' } }, updatedAt: Date.now() }
    })
    if (send) await this.dispatchAgentInteraction(input, context)
    return (await this.inspectAgentInteractionOperation(input))!
  }

  private async dispatchAgentInteraction(input: AgentMuxAgentInteractionInput, context?: AgentInputCallContext): Promise<void> {
    const requestedSession = await this.registry.resolveMetadata(input.agentSessionId, 'local', () => context?.requestSignal?.throwIfAborted())
    if (!sameRun(requestedSession.run, input.expectedRun)) {
      throw new AgentMuxError(
        'Agent Session changed before its interaction was answered.',
        'STALE_AGENT_SESSION'
      )
    }
    const canonical = await this.registry.refresh(requestedSession.agentSessionId, requestedSession.run)
    const pending = canonical.pendingInteraction
    const hookRequest = [pending?.request, ...(pending?.additionalRequests ?? [])].find(request =>
      request?.id === input.response.requestId && request.kind === 'permission' && request.permissionHook)
    if (hookRequest?.kind === 'permission' && hookRequest.permissionHook) {
      if (!isDeepStrictEqual(agentInteractionRequestTarget(hookRequest), agentInteractionRequestTarget(input.expectedRequest)))
        throw new AgentMuxError('The exact original interaction request changed.', 'UNKNOWN_AGENT_INTERACTION')
      await this.respondPermissionHook(canonical, hookRequest, input.response, input.operationId, context)
      return
    }
    if (pending && pending.request.evidence.source !== 'acp' && !pending.response) {
      throw new AgentMuxError(agentInteractionResponseUnavailableReason(pending) ??
        'This request has no addressable reply channel. Answer it in the original terminal.', 'AGENT_INTERACTION_UNCONFIRMED')
    }
    await this.connectRuntime()
    const assertOriginalResponseTarget = () => {
      const current = this.requireAgentSession(requestedSession.agentSessionId)
      if (!sameRun(current.run, requestedSession.run) || !sameNativeHandle(current.nativeHandle, canonical.nativeHandle) ||
          !isDeepStrictEqual(current.pendingInteraction?.request, pending?.request)) {
        throw new AgentMuxError('The original interaction target changed before dispatch.', 'STALE_AGENT_SESSION')
      }
    }
    assertOriginalResponseTarget()
    if (!pending || pending.request.id !== input.response.requestId) {
      throw new AgentMuxError('Agent interaction is not pending.', 'UNKNOWN_AGENT_INTERACTION')
    }
    const response = normalizeAgentInteractionResponse(pending.request, input.response)
    if (pending.request.evidence.source === 'acp') {
      await context?.assertCurrent?.()
      const claim: { respond?: () => Promise<void> } = {}
      await this.updateExactAgentSession(input.agentSessionId, input.expectedRun, current => {
        delete claim.respond
        const receipt = current.interactionOperations?.[input.operationId]
        if (!receipt) throw new AgentMuxError('The original ACP response operation is unavailable.', 'UNKNOWN_AGENT_INTERACTION')
        if (receipt.delivery !== 'saved' || receipt.nativeCompleted) return current
        const request = current.pendingInteraction?.request
        if (request?.evidence.source !== 'acp' || !isDeepStrictEqual(agentInteractionRequestTarget(request), receipt.expectedRequest) ||
            !sameNativeHandle(current.nativeHandle, canonical.nativeHandle))
          throw new AgentMuxError('The exact original ACP interaction callback is unavailable.', 'AGENT_INTERACTION_UNCONFIRMED')
        context?.requestSignal?.throwIfAborted()
        claim.respond = this.acp.prepareInteractionResponse(request, response)
        return interactionReceiptPatch(current, input.operationId, { delivery: 'unknown' })
      })
      if (!claim.respond) return
      await claim.respond()
      await this.updateExactAgentSession(input.agentSessionId, input.expectedRun, current => interactionReceiptPatch(current, input.operationId, { delivery: 'acp-acknowledged' }))
      return
    }
    if (!pending.response) {
      throw new AgentMuxError(agentInteractionResponseUnavailableReason(pending) ??
        'This request has no addressable reply channel. Answer it in the original terminal.', 'AGENT_INTERACTION_UNCONFIRMED')
    }
    const data = this.providers.get(requestedSession.providerId).planInteractionResponse(pending.request, response).data
    await this.serializeAgentInput(requestedSession, async (session, run) => {
      await this.submitNativeInteractionResponse(session, run, pending.request, response,
        digestInteractionResponse(response), input.operationId, data)
    }, { kind: 'semantic', bytes: null, work: 'interaction-response' })
  }

  /** Hook ingress hands the authenticated turn-end callback to the notification owner, which alone decides it. */
  private adoptTurnEndDecision(event: NativeHookEnvelope): boolean {
    const session = this.registry.findByRun(runRef(event.runId))
    const decision = session ? this.providers.get(session.providerId).hook.turnEndDecision : undefined
    if (!session || !decision || session.agentSessionId !== event.agentSessionId || session.providerId !== event.providerId) return false
    return this.messageNotifications.adoptTurnEnd({ session: this.projectSession(session), receipt: session.hookReceipt,
      receiptId: event.receiptId, decision, payload: event.payload ?? {} })
  }

  /** A native queue's own admission report for a turn-end notice goes to the notification owner, which alone records it. */
  private async acceptTurnEndAdmission(event: NativeHookEnvelope): Promise<void> {
    const session = this.registry.findByRun(runRef(event.runId))
    const provider = session ? this.providers.get(session.providerId) : undefined, decision = provider?.hook.turnEndDecision
    if (!session || !provider || !decision?.admission || session.agentSessionId !== event.agentSessionId || session.providerId !== event.providerId ||
        resolveHookEventName(event.eventName, event.payload ?? {}, provider.hook.eventNameSource) !== decision.admission.eventName) return
    try {
      await this.messageNotifications.admitTurnEnd({ session: this.projectSession(session), receipt: session.hookReceipt,
        receiptId: event.receiptId, decision, payload: event.payload ?? {} })
    } catch (error) {
      this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId, code: 'A2A_NOTIFICATION_UNCONFIRMED',
        message: `The native queue's Inbox notice report could not be recorded. The original messages and healthy manual input are retained. ${error instanceof Error ? error.message : String(error)}`,
        evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
    }
  }

  private async closePermissionHook(agentSessionId: string, runId: string, receiptId: string, decided: boolean): Promise<void> {
    const session = this.registry.findByRun(runRef(runId))
    if (!session || session.agentSessionId !== agentSessionId || !session.pendingInteraction) return
    await this.updatePermissionHookRequest(session, receiptId, request => ({ ...request,
      permissionHook: { ...request.permissionHook!, closed: decided ? 'decision-returned' : 'abstained' } }))
  }

  private async updatePermissionHookRequest(session: AgentMuxAgentSession, receiptId: string,
    change: (request: Extract<AgentMuxInteractionRequest, { kind: 'permission' }>, session: AgentMuxStoredAgentSession) => AgentMuxInteractionRequest): Promise<AgentMuxStoredAgentSession> {
    const next = await this.updateExactAgentSession(session.agentSessionId, session.run, current => {
      const pending = current.pendingInteraction
      if (!pending) throw new AgentMuxError('The original permission request is no longer retained.', 'UNKNOWN_AGENT_INTERACTION')
      let found = false
      const update = (request: AgentMuxInteractionRequest) => {
        if (request.kind !== 'permission' || request.permissionHook?.receiptId !== receiptId) return request
        found = true
        return change(request, current)
      }
      const request = update(pending.request)
      const additionalRequests = pending.additionalRequests?.map(update)
      if (!found) throw new AgentMuxError('The original permission callback does not match this request.', 'UNKNOWN_AGENT_INTERACTION')
      const next = { ...current, pendingInteraction: { ...pending, request, ...(additionalRequests ? { additionalRequests } : {}) }, updatedAt: Date.now() }
      const hookResponse = [request, ...(additionalRequests ?? [])].find(candidate => candidate.kind === 'permission' && candidate.permissionHook?.receiptId === receiptId)
      const response = hookResponse?.kind === 'permission' ? hookResponse.permissionHook?.response : undefined
      return response ? interactionReceiptPatch(next, response.operationId, { delivery: response.delivery === 'connection-written' ? 'hook-written' : response.delivery }) : next
    })
    this.publishSession(next)
    return next
  }

  private async respondPermissionHook(session: AgentMuxStoredAgentSession,
    request: Extract<AgentMuxInteractionRequest, { kind: 'permission' }>,
    input: AgentMuxInteractionResponse, operationId: string, context?: AgentInputCallContext): Promise<void> {
    context?.requestSignal?.throwIfAborted()
    const value = normalizeAgentInteractionResponse(request, input)
    if (value.kind !== 'permission' || !request.permissionHook) throw new AgentMuxError('Permission Hook response kind changed.', 'INVALID_AGENT_INTERACTION_RESPONSE')
    const receiptId = request.permissionHook.receiptId
    const responseDigest = digestInteractionResponse(value)
    const contribution = this.providers.get(session.providerId).hook.permissionDecision
    const output = value.decision.outcome === 'cancelled' ? null : contribution?.outputs[value.decision.optionId]
    if (output === undefined) throw new AgentMuxError('The Provider does not declare this Hook decision.', 'AGENT_INTERACTION_UNSUPPORTED')
    const original = request.permissionHook.response
    if (original && (original.operationId !== operationId || original.responseDigest !== responseDigest)) {
      throw new AgentMuxError('This original permission callback already has a different response.', 'AGENT_INTERACTION_RESPONSE_CONFLICT')
    }
    if (original?.delivery === 'connection-written') return
    if (original?.delivery === 'unknown') throw new AgentMuxError('The original Hook response is unknown; it will not be replayed.', 'AGENT_INTERACTION_UNCONFIRMED')
    // A frozen/attempted terminal response remains on its original transport.
    if (session.pendingInteraction?.request.id === request.id && (session.pendingInteraction.response || session.pendingInteraction.nativeInput)) {
      throw new AgentMuxError('This request already has terminal input to reconcile; it cannot be answered through a Hook.', 'AGENT_INTERACTION_UNCONFIRMED')
    }
    let claimed = false, dispatchStarted = false
    try {
      await this.registry.refresh(session.agentSessionId, session.run)
      await context?.assertCurrent?.()
      await this.updatePermissionHookRequest(session, receiptId, (current, saved) => {
        if (current.permissionHook?.closed || current.permissionHook?.nativeTurnEnded || permissionNativeTurnEnd(saved, current) || !this.hookServer.hasPermissionCallback(session.agentSessionId, session.run.runId, receiptId)) {
          throw new AgentMuxError('The original permission Hook callback is closed. Use the original terminal.', 'AGENT_INTERACTION_UNCONFIRMED')
        }
        const previous = current.permissionHook?.response
        if (previous && (previous.operationId !== operationId || previous.responseDigest !== responseDigest || previous.delivery !== 'saved')) {
          throw new AgentMuxError('The original permission decision has already been dispatched.', 'AGENT_INTERACTION_UNCONFIRMED')
        }
        return { ...current, permissionHook: { ...current.permissionHook!, response: { value, operationId, responseDigest, delivery: 'saved' } } }
      })
      // Only this existing saved-to-unknown CAS claims the original decision dispatch.
      // A concurrent save or claim loser never owns the original callback's None exit.
      await this.updatePermissionHookRequest(session, receiptId, (current, saved) => {
        if (current.permissionHook?.closed || current.permissionHook?.nativeTurnEnded || permissionNativeTurnEnd(saved, current) || current.permissionHook?.response?.operationId !== operationId ||
            current.permissionHook.response.delivery !== 'saved' ||
            !this.hookServer.hasPermissionCallback(session.agentSessionId, session.run.runId, receiptId)) {
          throw new AgentMuxError('The original permission callback changed before dispatch.', 'AGENT_INTERACTION_UNCONFIRMED')
        }
        return { ...current, permissionHook: { ...current.permissionHook, response: { ...current.permissionHook.response, delivery: 'unknown' } } }
      })
      claimed = true
      await context?.assertCurrent?.()
      context?.requestSignal?.throwIfAborted()
      // Authority may await another Core owner. Read its exact durable target after that wait,
      // then reach the original callback resolution without another unchecked await.
      const current = await this.registry.refresh(session.agentSessionId, session.run), pending = current.pendingInteraction
      context?.requestSignal?.throwIfAborted()
      const target = [pending?.request, ...(pending?.additionalRequests ?? [])].find(candidate => candidate?.id === request.id)
      if (!sameRun(current.run, session.run) || target?.kind !== 'permission' || !target.permissionHook || target.permissionHook.nativeTurnEnded || permissionNativeTurnEnd(current, target) ||
          !isDeepStrictEqual(agentInteractionRequestTarget(target), agentInteractionRequestTarget(request)) ||
          current.nativeHandle?.kind === 'provider' && target.permissionHook.nativeSessionId !== undefined && target.permissionHook.nativeSessionId !== current.nativeHandle.sessionId) {
        throw new AgentMuxError('The original permission target changed before dispatch.', 'AGENT_INTERACTION_UNCONFIRMED')
      }
      dispatchStarted = true
      await this.hookServer.respondPermission(session.agentSessionId, session.run.runId, receiptId, output === null ? null : structuredClone(output))
      await this.updatePermissionHookRequest(session, receiptId, current => ({ ...current,
        permissionHook: { ...current.permissionHook!, response: { ...current.permissionHook!.response!, delivery: 'connection-written' } } }))
    } catch (error) {
      if (claimed && !dispatchStarted) {
        // This caller won the dispatch claim and no original response call occurred. Release the exact callback without a decision;
        // revocation must not leave Native waiting behind a response we know was never sent.
        this.hookServer.abstainPermission(session.agentSessionId, session.run.runId, receiptId)
        try {
          await this.updatePermissionHookRequest(session, receiptId, current => {
              const response = current.permissionHook?.response
              return response?.operationId === operationId && response.delivery === 'unknown'
                ? { ...current, permissionHook: { ...current.permissionHook!, closed: 'abstained', response: { ...response, delivery: 'saved' } } }
                : current
          })
        } catch { /* The original rejection and durable choice remain; never retry this callback. */ }
      }
      throw error
    }
  }

  /**
   * Set an Agent's live security posture in-band. The renderer sends a mode id; the Provider resolves that
   * mode's declared keystroke core-side (its bytes never cross IPC), and it is written over the SAME
   * PTY-input transport a prompt uses. It is not a launch flag: it drives the Provider's own in-band
   * control, so it takes effect on the running process rather than silently no-oping. Fails closed on a
   * Provider that declares no posture control or a mode it does not declare.
   */
  private runControls: RunControlOperations | undefined
  private runControlOperations(): RunControlOperations {
    return this.runControls ??= new RunControlOperations(join(this.agentSessionStorePath() ? dirname(this.agentSessionStorePath()!) : this.kernel.stateDirectory, 'run-control-operations'))
  }

  async inspectAgentPosture(value: PostureInspect): Promise<PostureInspection> {
    const input = parsePostureInspect(value)
    if (input.hostId !== 'local') throw new AgentMuxError('Use the original Core for this posture observation.', 'INVALID_CONTROL_REQUEST')
    if (input.operationId !== undefined) {
      const operation = await this.runControlOperations().inspect(input.operationId)
      if (operation && (operation.action !== 'agent-posture' || operation.target.agentSessionId !== input.agentSessionId)) throw new AgentMuxError('The original posture operation belongs to another Session.', 'RUN_CONTROL_OPERATION_CONFLICT')
      return { kind: 'operation', agentSessionId: input.agentSessionId, operationId: input.operationId, operation: operation as PostureReceipt | null }
    }
    this.requireConnected()
    const session = await this.registry.refresh(input.agentSessionId, input.expectedRun)
    if (!sameRun(session.run, input.expectedRun)) throw new AgentMuxError('The original posture Run changed.', 'STALE_AGENT_SESSION')
    const control = this.providers.get(session.providerId).catalog.postureControl ?? null
    return { kind: 'declaration', target: { hostId: 'local', runtimeId: this.terminalCreationRuntimeIdentity().runtimeId,
      agentSessionId: session.agentSessionId, expectedRun: { ...session.run }, providerId: session.providerId },
      control, controlDigest: control ? postureControlDigest(control) : null, currentMode: { status: 'unknown' } }
  }

  /** Explicit, bounded observation of this one native source; ordinary status reads use the retained projection. */
  async inspectAgentInformation(value: AgentInformationInspect, requestSignal?: AbortSignal): Promise<AgentInformationInspection> {
    const input = parseAgentInformationInspect(value)
    if (input.hostId !== 'local') throw new AgentMuxError('Use the original information Host.', 'INVALID_CONTROL_REQUEST')
    const session = await this.registry.refresh(input.agentSessionId, input.expectedRun)
    if (!sameRun(session.run, input.expectedRun)) throw new AgentMuxError('The original information Run changed.', 'STALE_AGENT_SESSION')
    const target = { hostId: 'local', runtimeId: this.terminalCreationRuntimeIdentity().runtimeId,
      agentSessionId: session.agentSessionId, expectedRun: session.run, providerId: session.providerId }
    const provider = this.providers.get(session.providerId), handle = session.nativeHandle
    void this.ensureNativeConfigurationObservation(session)
    const retained = session.recoveryInformation
    const previous = retained && sameRun(retained.run, session.run) && handle?.kind === 'provider' &&
      retained.snapshot.nativeSessionId === handle.sessionId && retained.actorId === session.nativeActor?.actorId ? retained.snapshot : null
    const oldConfiguration = this.retainedNativeConfiguration(session)
    const kept = structuredClone({ kind: 'information' as const, target, snapshot: previous, configuration: oldConfiguration })
    if (handle?.kind !== 'provider' || handle.providerId !== session.providerId) return { ...kept,
      issue: { code: 'AGENT_INFORMATION_SOURCE_UNCONFIRMED', message: 'The original native session is unconfirmed. Existing Agent capabilities remain available.' } }
    if (!provider.readInformation && previous) return kept
    if (!provider.readInformation) return { ...kept,
      issue: { code: 'AGENT_INFORMATION_UNSUPPORTED', message: 'This Provider has no native session information reader.' } }
    const run = await this.requireCurrentAgentRun(session)
    if (run.state.type !== 'running' || run.pid === null) return { ...kept,
      issue: { code: 'AGENT_INFORMATION_RUN_UNAVAILABLE', message: 'The original Run is not available for a fresh native information read.' } }
    const signal = requestSignal ? AbortSignal.any([requestSignal, AbortSignal.timeout(5_000)]) : AbortSignal.timeout(5_000)
    const context = { processId: run.pid, ...(session.nativeActor ? { nativeActor: session.nativeActor } : {}), nativeHandle: handle,
      workspacePath: session.workspacePath, signal }
    let information: AgentInformationSnapshot | undefined, failed = false
    try { information = parseAgentInformationSnapshot(await provider.readInformation(context, handle.sessionId)) }
    catch { failed = true }
    requestSignal?.throwIfAborted()
    let current = await this.registry.refresh(session.agentSessionId, session.run)
    const currentRun = await this.requireCurrentAgentRun(current)
    if (!matchesProviderNativeSessionTarget(handle, current.nativeHandle) || !isDeepStrictEqual(current.nativeActor, session.nativeActor) ||
        currentRun.state.type !== 'running' || currentRun.pid !== run.pid) throw new AgentMuxError(
      'The original native information source changed. Its Session and input are kept.', 'STALE_AGENT_SESSION')
    let snapshot = this.retainedNativeInformation(current)?.snapshot ?? null
    let issue: AgentInformationInspection['issue']
    if (information) {
      if (information.nativeSessionId !== handle.sessionId) throw new AgentMuxError('Native information belongs to another Session.', 'CONTROL_PROTOCOL_ERROR')
      const observed = information
      const saved = await this.updateExactAgentSession(session.agentSessionId, session.run, current => {
        if (!matchesProviderNativeSessionTarget(handle, current.nativeHandle) || !isDeepStrictEqual(current.nativeActor, session.nativeActor)) return current
        const latest = this.retainedNativeInformation(current)
        const recoveryInformation = latest && latest.snapshot.observedAt > observed.observedAt ? latest : {
          run: current.run, snapshot: observed, ...(current.nativeActor ? { actorId: current.nativeActor.actorId } : {}) }
        return { ...current, recoveryInformation }
      })
      current = saved
      snapshot = this.retainedNativeInformation(saved)?.snapshot ?? null
    } else if (failed) issue = { code: 'AGENT_INFORMATION_READ_UNAVAILABLE', message: 'Native information could not be refreshed. Any retained sample keeps its original observation time.' }
    this.publishSession(current)
    return structuredClone<AgentInformationInspection>({ kind: 'information', target, snapshot, configuration: this.retainedNativeConfiguration(current), ...(issue ? { issue } : {}) })
  }

  async inspectAgentConfiguration(value: AgentConfigurationInspect): Promise<AgentConfigurationInspection> {
    const input = parseAgentConfigurationInspect(value)
    if (input.hostId !== 'local') throw new AgentMuxError('Use the original configuration Host.', 'INVALID_CONTROL_REQUEST')
    if (input.operationId !== undefined) {
      const original = await this.runControlOperations().inspect(input.operationId)
      const operation = original?.action === 'agent-configuration' && original.target.agentSessionId === input.agentSessionId ? original : null
      return { kind: 'operation', agentSessionId: input.agentSessionId, operationId: input.operationId, operation }
    }
    const session = await this.registry.refresh(input.agentSessionId, input.expectedRun)
    if (!sameRun(session.run, input.expectedRun)) throw new AgentMuxError('The original configuration Run changed.', 'STALE_AGENT_SESSION')
    void this.ensureNativeConfigurationObservation(session)
    const runtime = this.terminalCreationRuntimeIdentity()
    const target = { hostId: 'local', runtimeId: runtime.runtimeId, agentSessionId: session.agentSessionId,
      expectedRun: { ...session.run }, providerId: session.providerId }
    const actor = session.nativeActor, provider = this.providers.get(session.providerId)
    if (!provider.readConfiguration ||
        session.nativeHandle?.kind !== 'provider' || session.nativeHandle.providerId !== session.providerId) return { kind: 'configuration', target, snapshot: null }
    const run = await this.requireCurrentAgentRun(session)
    if (run.state.type !== 'running' || run.pid === null) return { kind: 'configuration', target, snapshot: null }
    const previous = this.nativeConfigurations.get(session.agentSessionId)
    const observed = await provider.readConfiguration({ ...(actor ? { nativeActor: actor } : {}), nativeHandle: session.nativeHandle, processId: run.pid, workspacePath: session.workspacePath,
      signal: AbortSignal.timeout(1_500) }, session.nativeHandle.sessionId)
    const snapshot = observed === null ? null : this.parseNativeConfiguration(session, observed)
    const current = await this.registry.refresh(session.agentSessionId, session.run)
    if (!matchesProviderNativeSessionTarget(session.nativeHandle, current.nativeHandle) || !isDeepStrictEqual(current.nativeActor, actor)) throw new AgentMuxError('The original configuration source changed.', 'STALE_AGENT_SESSION')
    // Ordered native reads can enrich their same-stream sample with its catalog.
    // Unordered reads keep the existing no-overwrite guard, including null.
    if (this.acceptNativeConfigurationRead(current, snapshot, previous)) {
      if (snapshot) this.nativeConfigurations.set(session.agentSessionId, { run: session.run, nativeSessionId: session.nativeHandle.sessionId,
        actorId: actor?.actorId, observedAt: Date.now(), snapshot })
      else this.nativeConfigurations.delete(session.agentSessionId)
      this.publishSession(current)
    }
    return structuredClone<AgentConfigurationInspection>({ kind: 'configuration', target,
      snapshot: this.retainedNativeConfiguration(current) })
  }

  async setAgentConfiguration(value: import('./agent-configuration.js').AgentConfigurationSet, context: RunControlContext): Promise<AgentConfigurationReceipt> {
    const input = parseAgentConfigurationSet(value), actor = parseRunControlActor(context?.actor), operations = this.runControlOperations()
    const original = await operations.original(input, actor)
    if (original) return original
    this.requireConnected()
    const runtime = this.terminalCreationRuntimeIdentity()
    if (input.target.hostId !== 'local' || runtime.runtimeId !== input.target.runtimeId) throw new AgentMuxError(
      'The original configuration Runtime changed.', 'TERMINAL_RUNTIME_MISMATCH')
    const session = await this.registry.refresh(input.target.agentSessionId, input.target.expectedRun)
    const provider = this.providers.get(session.providerId), nativeActor = session.nativeActor
    if (session.providerId !== input.target.providerId || !provider.setConfiguration || session.nativeHandle?.kind !== 'provider' || session.nativeHandle.providerId !== provider.id) throw new AgentMuxError(
      'The original Session has no confirmed native configuration control.', 'AGENT_CONFIGURATION_UNAVAILABLE')
    const run = await this.requireCurrentAgentRun(session)
    if (run.state.type !== 'running' || run.pid === null) throw new AgentMuxError(
      'The original configuration Run is unavailable. Its Session is retained.', 'AGENT_RUN_NOT_RUNNING')
    const signal = context.requestSignal ? AbortSignal.any([context.requestSignal, AbortSignal.timeout(5_000)]) : AbortSignal.timeout(5_000)
    const assertCurrent = async () => {
      signal.throwIfAborted(); await context.assertCurrent?.(); signal.throwIfAborted()
      const current = await this.registry.refresh(session.agentSessionId, session.run)
      if (!isDeepStrictEqual(current.nativeActor, nativeActor) || !matchesProviderNativeSessionTarget(session.nativeHandle, current.nativeHandle) ||
          this.terminalCreationRuntimeIdentity().instanceId !== runtime.instanceId) throw new AgentMuxError(
        'The original configuration target changed.', 'STALE_AGENT_SESSION', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
    }
    await assertCurrent()
    await operations.prepare(input, actor, runtime)
    const claim = await operations.claim(input, actor)
    if (!claim.dispatched) return claim.receipt
    const before = this.nativeConfigurations.get(session.agentSessionId)
    try {
      await assertCurrent()
      const reply = await provider.setConfiguration({ processId: run.pid, ...(nativeActor ? { nativeActor } : {}), nativeHandle: session.nativeHandle, workspacePath: session.workspacePath, signal }, session.nativeHandle.sessionId,
        { configId: input.configId, value: input.value, expectedRevision: input.expectedRevision, requestId: claim.receipt.nativeOperationId,
          ...(this.retainedNativeConfiguration(session) ? { configuration: structuredClone(this.retainedNativeConfiguration(session)!) } : {}) })
      const snapshot = this.parseNativeConfiguration(session, reply)
      if (snapshot.options.find(option => option.id === input.configId)?.currentValue !== input.value) throw new AgentMuxError(
        'The native acknowledgement did not confirm the original configuration value.', 'CONTROL_PROTOCOL_ERROR')
      // The original native ACK remains an applied historical operation if its
      // Session moves on. Only an unchanged current source receives its projection.
      const current = this.registry.findByRun(session.run)
      let sameRuntime = false
      try { sameRuntime = this.terminalCreationRuntimeIdentity().instanceId === runtime.instanceId }
      catch { /* A failed current Runtime observation cannot reverse the original native ACK. */ }
      if (current?.agentSessionId === session.agentSessionId && matchesProviderNativeSessionTarget(session.nativeHandle, current.nativeHandle) &&
          isDeepStrictEqual(current.nativeActor, nativeActor) && sameRuntime &&
          snapshot.observation?.state !== 'unconfirmed' &&
          this.acceptNativeConfigurationRead(current, snapshot, before)) {
        this.nativeConfigurations.set(session.agentSessionId, { run: session.run, nativeSessionId: session.nativeHandle.sessionId,
          actorId: nativeActor?.actorId, observedAt: snapshot.observation?.observedAt ?? Date.now(), snapshot })
        this.publishSession(current)
      }
      return await operations.settle(input, actor, claim.receipt, { outcome: 'applied', acknowledgement: snapshot })
    } catch (error) {
      const notApplied = error instanceof AgentMuxError && error.controlFailure?.disposition === 'not_applied'
      return await operations.settle(input, actor, claim.receipt, { outcome: notApplied ? 'not-applied' : 'unknown', acknowledgement: null,
        issue: error instanceof AgentMuxError ? error.message : 'The original configuration acknowledgement was not observed.' })
    }
  }

  async setAgentPosture(value: AgentMuxAgentPostureInput, context: RunControlContext): Promise<PostureReceipt> {
    const input = parsePostureSet(value), actor = parseRunControlActor(context?.actor), operations = this.runControlOperations()
    const original = await operations.original(input, actor)
    if (original) return original // Reading an existing result does not revive its old input qualification.
    this.requireConnected()
    if (input.target.hostId !== 'local') throw new AgentMuxError('Use the original Core posture owner.', 'INVALID_CONTROL_REQUEST')
    const session = await this.registry.refresh(input.target.agentSessionId, input.target.expectedRun)
    if (!sameRun(session.run, input.target.expectedRun) || session.providerId !== input.target.providerId)
      throw new AgentMuxError('The original posture Session/Run/Provider changed.', 'STALE_AGENT_SESSION')
    const provider = this.providers.get(session.providerId), control = provider.catalog.postureControl
    if (!control || control.id !== input.controlId || postureControlDigest(control) !== input.expectedControlDigest)
      throw new AgentMuxError('The Provider posture declaration changed or is unsupported. Read its original declaration.', 'STALE_POSTURE_CONTROL')
    if (!control.modes.some(mode => mode.id === input.modeId)) throw new AgentMuxError('This Provider does not declare that posture mode.', 'AGENT_POSTURE_UNSUPPORTED')
    const plan = provider.planPostureSet(input.modeId)
    if (!plan.data) throw new AgentMuxError('Provider posture input cannot be empty.', 'INVALID_AGENT_PROVIDER')
    const runtime = this.terminalCreationRuntimeIdentity()
    if (runtime.runtimeId !== input.target.runtimeId) throw new AgentMuxError('The original posture Native Runtime changed.', 'TERMINAL_RUNTIME_MISMATCH')
    const assertCurrent = async () => {
      context.requestSignal?.throwIfAborted(); await context.assertCurrent?.(); context.requestSignal?.throwIfAborted()
      if (this.terminalCreationRuntimeIdentity().instanceId !== runtime.instanceId)
        throw new AgentMuxError('The original posture Native owner changed before input.', 'TERMINAL_RUNTIME_MISMATCH')
    }
    await assertCurrent()
    await operations.prepare(input, actor, runtime)
    await assertCurrent()
    const claim = await operations.claim(input, actor)
    if (!claim.dispatched) return claim.receipt
    try {
      const ack = await this.writeAgentInput(session, plan.data, 'user', 'posture', undefined,
        this.rawInputCall({ ...(context.requestSignal ? { requestSignal: context.requestSignal } : {}), assertCurrent }), claim.receipt.nativeOperationId)
      if (ack.runId !== input.target.expectedRun.runId || !ack.appliedByteRange ||
        ack.appliedByteRange.endByte - ack.appliedByteRange.startByte !== Buffer.byteLength(plan.data))
        throw new AgentMuxError('The original posture byte receipt does not match its input.', 'CONTROL_PROTOCOL_ERROR')
      return await operations.settle(input, actor, claim.receipt, { outcome: 'applied', acknowledgement: ack })
    } catch (error) {
      const notApplied = error instanceof AgentMuxError && (error.detail === 'not_applied' || error.controlFailure?.disposition === 'not_applied')
      return await operations.settle(input, actor, claim.receipt, { outcome: notApplied ? 'not-applied' : 'unknown', acknowledgement: null,
        issue: 'Original posture operation ' + input.operationId + ': ' + String(error) + '. Inspect the same operation; do not reinput.' })
    }
  }

  async resizeAgent(
    agentSessionId: string,
    expectedRun: AgentMuxRunRef,
    cols: number,
    rows: number
  ): Promise<AgentMuxRunAppliedSize> {
    this.requireConnected()
    const session = await this.resolveRawAgentSession(agentSessionId)
    if (!sameRun(session.run, expectedRun)) {
      throw new AgentMuxError(
        'Agent Session changed before its Run was resized.',
        'STALE_AGENT_SESSION'
      )
    }
    const applied = await this.resizeTerminal(expectedRun, cols, rows)
    // 屏幕几何变了，长命屏幕证据随之失效；下一次观察按新尺寸重建。
    this.screenEvidence.discard(agentSessionId, { source: 'resize', runId: expectedRun.runId })
    // 但**作废不等于恢复**（#660，与 #628 同族、触发点不同）：`discard()` 里的 `evidence.dispose()`
    // 同步 `notify()`，挂在这具证据上的 `wait()` 的 `inspect()` 看到 `disposed` 走 `abort()`，于是在途的
    // readiness 观察以 AGENT_PROMPT_READINESS_CANCELLED 结束——而 `observeReadiness` 的 `.catch` 对这个码
    // 是**静默早退**：不发 agent-error、不重挂、连自己那条 `readinessCancels` 表项都不删。
    //
    // 没有别的推进者能救它：`observeReadiness` 的其余调用点只有握手重跑（open / 重连）与 Stop hook。
    // 于是 resize 落在 readiness 窗口里 ⇒ `readyThroughByte` 永远停在 pending ⇒ 此后每条 prompt 被
    // AGENT_PROMPT_NOT_READY 拒掉，且没有出路。而 desktop 恰恰在 Agent 面板布局时就 resize
    // （runtime-controller 的 resizeSessionAttachment → resizeAgent），所以这个窗口是常态而非边角。
    // #628 补的那道 timeout 救不了它：CANCELLED 走的是上面那条静默出口，不是超时出口。
    //
    // 五个位置/条件约束，各自都由变异实测钉住（test/client-agent-resize-readiness.test.ts）：一次只改
    // 一件事，每个变异都只打红对应的那一条测试。
    //   1. 排在 `discard()` **之后**。挪到前面时旧 entry 还在表里且 `failed === false`，`ensure()` 会复用
    //      它（观察数不涨），随后 `discard()` 又把它打死——等于没重挂。
    //   2. 按**这一个** Session 重挂，不用 `cancelAllReadiness()`：那是全 Session 的，resize 一个 Agent
    //      不该动别人的观察。旧那条闭包由 `observeReadiness` 自己第一行的
    //      `readinessCancels.get(id)?.()` 收掉（身份相等才删），所以不会泄漏。
    //   3. 只在**仍然 pending** 时重挂。已就绪时重挂是白付一次从 byte 0 的全量重放：`markReady` 会走
    //      `readyThroughByte !== undefined` 那条早退，什么也不做。
    //   4. 只给**发起这次 resize 的那个 Run** 重挂。`sameRun` 这一项不是纵深防御而是可达分支：resize 是
    //      await 的，resume 会在同一个 agentSessionId 上换 Run，而新 Run 的 readiness 由它自己的握手路径
    //      负责挂——这里再挂一条，同一个 epoch 上两条观察会互相取消。
    //
    // 跨过上面那次 await 之后要重读 Session：Run 可能已经换掉、Session 可能已经退场。这里刻意用
    // `has()` 而不是 `requireAgentSession()`——resize 本身已经成功了，恢复动作的前提不成立时应当安静跳过，
    // 而不是把一次成功的 resize 变成 UNKNOWN_AGENT_SESSION。
    if (this.registry.has(agentSessionId)) {
      const current = this.registry.get(agentSessionId)
      const readiness = current.terminalPromptReadiness
      if (
        sameRun(current.run, expectedRun) &&
        readiness &&
        readiness.readyThroughByte === undefined
      ) {
        this.promptSubmission.observeReadiness(current, readiness)
      }
    }
    return applied
  }

  async signalAgent(agentSessionId: string, expectedRun: AgentMuxRunRef, signal: string, options: { promptOperationId: string } | undefined = undefined): Promise<void> {
    this.requireConnected()
    const session = await this.resolveRawAgentSession(agentSessionId)
    if (!sameRun(session.run, expectedRun)) {
      throw new AgentMuxError('Agent Session changed before its Run was interrupted.', 'STALE_AGENT_SESSION')
    }
    const provider = this.providers.get(session.providerId)
    const actor = session.nativeActor
    const acp = actor && provider.managedAcp?.protocolId === actor.protocolId ? provider.managedAcp : undefined
    if (signal === 'SIGINT' && acp && actor) {
      const run = await this.requireCurrentAgentRun(session)
      if (!acp.interrupt || run.state.type !== 'running' || run.pid === null || session.nativeHandle?.kind !== 'provider' ||
          session.nativeHandle.providerId !== provider.id) throw new AgentMuxError(
        'The original ACP interrupt target could not be confirmed.', 'AGENT_ACP_CANCEL_UNCONFIRMED')
      let expectedRequestId: string | undefined
      if (options) {
        const promptId = safeId(options.promptOperationId, 'Original prompt operation id')
        const record = await this.store.readPromptAdmission(agentSessionId, expectedRun, promptId)
        const original = record?.admission
        if (original?.inputKey?.kind !== 'prompt' || original.transport !== 'native' ||
            original.native.plan.operation !== 'submit' || original.native.plan.actorId !== actor.actorId ||
            original.native.plan.protocolId !== actor.protocolId || original.native.plan.threadId !== session.nativeHandle.sessionId ||
            original.native.outcome !== 'admitted' || !original.native.requestId) throw new AgentMuxError(
          'The original ACP prompt receipt could not be confirmed for this exact Run.', 'AGENT_ACP_CANCEL_UNCONFIRMED',
          undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
        expectedRequestId = original.native.requestId
      }
      await acp.interrupt({ nativeActor: actor, processId: run.pid, workspacePath: session.workspacePath,
        signal: AbortSignal.timeout(5_000) }, session.nativeHandle.sessionId, expectedRequestId)
      return
    }
    if (options) throw new AgentMuxError('The original Run cannot confirm protocol prompt cancellation.', 'AGENT_NATIVE_INPUT_UNAVAILABLE',
      undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
    await this.signalTerminal(expectedRun, signal)
  }

  /**
   * Stop one exact Session/Run and retire the Session. The receipt names the operation, the Runtime's
   * own stop disposition and every stage's outcome. A caller operationId fixes the lifecycle identity,
   * so an explicit retry with the same id continues the same Stop; a retained open Stop for this Run
   * always wins. Readers that join an in-flight Stop get its receipt with admission `joined`.
   */
  async stopAgent(agentSessionId: string, expectedRun: AgentMuxRunRef, options: { operationId?: string } = {}): Promise<AgentMuxAgentStopReceipt> {
    return await this.stopAgentWithAdmission(agentSessionId, expectedRun, options.operationId)
  }

  /** The Closeout check owns only a fresh Stop. An open operation is reconciled by its original receipt. */
  async stopAgentIfInputClear(proof: AgentCloseoutInputProof, operationId: string, scope?: AgentStopAdmissionScope): Promise<
    { state: 'stopped'; receipt: AgentMuxAgentStopReceipt } | { state: 'retained'; reason: 'pending' | 'unknown' }> {
    try {
      return { state: 'stopped', receipt: await this.stopAgentWithAdmission(proof.agentSessionId, proof.expectedRun, operationId, { proof, scope }) }
    } catch (error) {
      if (error instanceof AgentMuxError && error.code === 'AGENT_CLOSEOUT_INPUT_PENDING') return { state: 'retained', reason: 'pending' }
      // A disconnected observer cannot know whether reservation or Native Stop committed. Keep the
      // original operation for agent stop inspect; never turn this into another authorization.
      return { state: 'retained', reason: 'unknown' }
    }
  }

  private async stopAgentWithAdmission(agentSessionId: string, expectedRun: AgentMuxRunRef, operationId?: string,
    closeout?: { proof: AgentCloseoutInputProof; scope: AgentStopAdmissionScope | undefined }): Promise<AgentMuxAgentStopReceipt> {
    this.requireConnected()
    if (operationId !== undefined) safeId(operationId, 'Stop operation id')
    const flightKey = JSON.stringify([agentSessionId, expectedRun.runId])
    let flight = this.agentStopFlights.get(flightKey)
    if (flight && closeout) throw new AgentMuxError('A Stop is already open for this exact Run. Inspect that original operation.', 'AGENT_CLOSEOUT_INPUT_UNCONFIRMED')
    // A failed conditional qualification cannot withdraw an explicit Stop. A
    // durable reservation, including a lost admission ACK, still wins on retry.
    while (flight?.conditional) {
      try { await flight.admission; break } catch {
        if (this.agentStopFlights.get(flightKey) === flight) this.agentStopFlights.delete(flightKey)
        flight = this.agentStopFlights.get(flightKey)
      }
    }
    const joined = Boolean(flight)
    if (!flight) {
      flight = { readers: 0, retired: false, conditional: Boolean(closeout),
        admission: this.prepareAgentStop(agentSessionId, expectedRun, operationId, closeout) }
      this.agentStopFlights.set(flightKey, flight)
    }
    flight.readers++
    const asReader = (receipt: AgentMuxAgentStopReceipt) => joined ? { ...structuredClone(receipt), admission: 'joined' as const } : receipt
    try {
      const admission = await flight.admission
      if (flight.retirement) return asReader(await flight.retirement)
      const { session, stopOperation } = admission
      const stages = [...admission.stages], reservation = admission.reservation
      const fail = async (stage: AgentMuxAgentStopStageName, startedAt: number, error: unknown): Promise<never> => {
        const code = error instanceof AgentMuxError ? error.code : 'AGENT_STOP_FAILED', endedAt = Date.now()
        stages.push({ stage, startedAt, endedAt, outcome: 'failed', errorCode: code })
        const progress = { operationId: admission.operationId, stages,
          failure: { stage, code, message: (error instanceof Error ? error.message : String(error)).slice(0, 1024), observedAt: endedAt } }
        // The original failure stays the answer. A lost progress write leaves inspect showing an open
        // Stop without the failed stage, which is still true; it never replaces the failure itself.
        await this.registry.recordStopProgress(reservation, progress).catch(() => {})
        throw error
      }
      // Each explicit retry can reconcile the original operation independently.
      // A stalled Runtime receipt reader must not block the next Stop reader.
      let run: CtxmuxAdapterRun | null = null
      const observedAt = Date.now()
      try {
        run = await this.requireCurrentAgentRun(session)
      } catch (error) {
        if (flight.retirement) return asReader(await flight.retirement)
        if (!(error instanceof AgentMuxError) || error.code !== 'STALE_AGENT_SESSION_BINDING') await fail('runtime-observe', observedAt, error)
      }
      if (flight.retirement) return asReader(await flight.retirement)
      const observed: AgentMuxAgentStopRuntime['observed'] = !run ? 'not-found' : run.state.type
      stages.push({ stage: 'runtime-observe', startedAt: observedAt, endedAt: Date.now(), outcome: run ? 'ok' : 'not-found' })
      let disposition: AgentMuxAgentStopRuntime['stop'] = 'not-required'
      const stopAt = Date.now()
      if (run?.state.type === 'running') {
        // One durable write before the only step that can hang on the Runtime. It is evidence, not a
        // precondition: if it cannot be written the Stop still goes ahead and retires with its full record.
        await this.registry.recordStopProgress(reservation, { operationId: admission.operationId, stages }).catch(() => {})
        try { disposition = (await this.kernel.stop(stopOperation)).disposition }
        catch (error) {
          if (flight.retirement) return asReader(await flight.retirement)
          if (!(error instanceof AgentMuxError) || error.code !== 'CTXMUX_run_not_found') await fail('runtime-stop', stopAt, error)
          disposition = 'not-found'
        }
        stages.push({ stage: 'runtime-stop', startedAt: stopAt, endedAt: Date.now(), outcome: disposition === 'not-found' ? 'not-found' : 'ok' })
      } else {
        if (run) await this.releaseRunAttachment(session.run)
        stages.push({ stage: 'runtime-stop', startedAt: stopAt, endedAt: Date.now(), outcome: 'skipped' })
      }
      // The taken-over resume's one retained Run belongs to this Session too, so it stops with it.
      let supersededResume = reservation.supersededResume
      if (supersededResume?.retainedRun) {
        const retainedAt = Date.now()
        const retainedStop = await this.stopRetainedResumeRun(supersededResume.retainedRun)
          .catch(error => fail('retained-run-stop', retainedAt, error))
        stages.push({ stage: 'retained-run-stop', startedAt: retainedAt, endedAt: Date.now(), outcome: retainedStop === 'not-found' ? 'not-found' : retainedStop === 'not-required' ? 'skipped' : 'ok' })
        supersededResume = { ...supersededResume, retainedStop }
      }
      // A late original reader joins the same retirement, even after the Session
      // leaves the registry. A failed cleanup permits explicit retry of that tail.
      if (!flight.retirement) {
        const record: AgentMuxAgentStopRecord = { operationId: admission.operationId, lifecycleOperationId: reservation.operationId,
          runtime: { observed, stop: disposition }, stages, ...(supersededResume ? { supersededResume } : {}) }
        const retirement = this.retireStoppedAgent(session, reservation, record, admission.admission, () => { flight.retired = true })
        flight.retirement = retirement
        void retirement.catch(() => { if (!flight.retired && flight.retirement === retirement) delete flight.retirement })
      }
      return asReader(await flight.retirement)
    } finally {
      flight.readers--
      if (!flight.readers && this.agentStopFlights.get(flightKey) === flight) this.agentStopFlights.delete(flightKey)
    }
  }

  private async prepareAgentStop(agentSessionId: string, expectedRun: AgentMuxRunRef, callerOperationId?: string,
    closeout?: { proof: AgentCloseoutInputProof; scope: AgentStopAdmissionScope | undefined }): Promise<AgentStopAdmission> {
    const startedAt = Date.now()
    const session = await this.resolveRawAgentSession(agentSessionId)
    if (!sameRun(session.run, expectedRun)) {
      throw new AgentMuxError('Agent Session changed before its Run was stopped.', 'STALE_AGENT_SESSION')
    }
    // The registry admits only this exact Run's original Stop for a targeted claim.
    const retained = (closeout ? undefined : (await this.registry.claimStaleLifecycles(Date.now(), { agentSessionId, expectedRun }))[0]) as
      Extract<AgentMuxLifecycleReservation, { kind: 'stop' }> | undefined
    // A retained Stop keeps the identity it was admitted with, never the retry's; a Stop admitted
    // before its caller identity was recorded has only its lifecycle identity.
    const operationId = retained ? retained.progress?.operationId ?? retained.operationId : callerOperationId ?? mintObjectId()
    const lifecycleOperationId = retained?.operationId ?? agentLifecycleOperationIdentity('stop', agentSessionId, operationId)
    // A retained Stop keeps the admission it was first given; only a new Stop is admitted now.
    const admitted: AgentMuxAgentStopStage = retained?.progress?.stages.find(stage => stage.stage === 'admission') ??
      { stage: 'admission', startedAt, endedAt: startedAt, outcome: 'ok' }
    // A prepared resume of this exact Run may hold the Session; the Runtime fence for its creation key is
    // the only witness that lets this Stop take it over. The fence refuses when no witness can exist.
    const supersededResume = retained || closeout ? undefined : await this.fencePreparedResume(agentSessionId, expectedRun)
    const stopOperation = retained ? retained.stopOperation : await this.kernel.prepareStop(expectedRun.runId, lifecycleOperationId)
    if (!retained) admitted.endedAt = Date.now()
    const reserve = () => this.registry.reserveExisting('stop', agentSessionId, expectedRun, lifecycleOperationId, stopOperation,
      { progress: { operationId, stages: [admitted] }, ...(supersededResume ? { supersededResume } : {}) })
    const reserveCloseout = ({ proof, scope }: NonNullable<typeof closeout>) => {
      const admit = () => this.store.withPromptSubmission(agentSessionId, () =>
        this.messageQueue.admitCloseoutStop(agentSessionId, expectedRun.runId, proof.sourceMessageId, proof.cut, async () => {
          const current = await this.store.readMetadata(agentSessionId)
          if (!current || !sameRun(current.run, expectedRun) || await this.store.readLifecycleReservation(agentSessionId))
            throw new AgentMuxError('The original Run or its lifecycle changed before closeout admission.', 'AGENT_CLOSEOUT_INPUT_UNCONFIRMED')
          if (current.pendingInteraction || current.semanticStatus?.state === 'working' || this.closeoutLanePending(agentSessionId, expectedRun))
            throw new AgentMuxError('Original input is pending. The Run and its input are retained.', 'AGENT_CLOSEOUT_INPUT_PENDING')
          const prompt = current.promptCompletionAdmission
          if (prompt?.intent && sameRun(prompt.intent.run, expectedRun) && !prompt.acknowledged && !agentPromptNotApplied(current))
            throw new AgentMuxError('The original prompt admission has no confirmed outcome. The Run is retained.', 'AGENT_CLOSEOUT_INPUT_UNCONFIRMED')
          return await reserve()
        }))
      return scope ? scope(admit) : admit()
    }
    const reservation = retained ?? (closeout ? await reserveCloseout(closeout) : await reserve())
    // Intent is recorded only after admission succeeds. Keep this prepared
    // identity through observation/receipt/cleanup failures until retirement;
    // no individual reader can release another reader's accepted operation.
    this.stopRequestedRuns.add(expectedRun.runId)
    return { session, reservation, stopOperation, operationId, stages: [admitted], admission: retained ? 'retained' : 'new' }
  }

  /** Stop the one Run a taken-over resume left under its key; an ended or absent Run needs no stop. */
  private async stopRetainedResumeRun(run: AgentMuxRunRef): Promise<AgentMuxAgentStopRuntime['stop']> {
    let observed: CtxmuxAdapterRun
    try { observed = await this.kernel.status(run.runId) }
    catch (error) { if (error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found') return 'not-found'; throw error }
    if (observed.state.type !== 'running') return 'not-required'
    this.stopRequestedRuns.add(run.runId)
    try { return (await this.kernel.stop(await this.kernel.prepareStop(run.runId))).disposition }
    catch (error) { if (error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found') return 'not-found'; throw error }
  }

  private async fencePreparedResume(agentSessionId: string, expectedRun: AgentMuxRunRef): Promise<AgentMuxStopSupersededResume | undefined> {
    const fenced = await this.recovery.fencePreparedResumeForStop(agentSessionId, expectedRun)
    if (!fenced) return undefined
    const { holder, witness } = fenced, resumeOperationId = holder.preparedSession?.continuity?.operationId
    return { lifecycleOperationId: holder.operationId, fence: witness.fence, runtimeId: witness.runtimeId,
      ...(resumeOperationId ? { resumeOperationId } : {}), ...(witness.run ? { retainedRun: { runId: witness.run.runId } } : {}) }
  }

  private async retireStoppedAgent(session: AgentMuxAgentSession, reservation: Extract<AgentMuxLifecycleReservation, { kind: 'stop' }>,
    record: AgentMuxAgentStopRecord, admission: AgentStopAdmission['admission'], onRetired: () => void): Promise<AgentMuxAgentStopReceipt> {
    const agentSessionId = session.agentSessionId
    await this.hookBindings.get(session.run.runId)?.close()
    // A lost Store commit ACK can leave this old reader unconfirmed while the
    // original identity has already been explicitly reopened with another Run.
    if (this.registry.has(agentSessionId) && !sameRun(this.registry.get(agentSessionId).run, session.run)) {
      throw new AgentMuxError('Agent Session changed before its original Stop cleanup.', 'STALE_AGENT_SESSION')
    }
    this.forgetHookBinding(session.run.runId)
    this.settleHookRestore(session)
    // The retirement time is the commit's own fact, so the stage spans the time until that commit was
    // requested; the retirement record's observedAt says when it landed.
    const commitAt = Date.now()
    const final: AgentMuxAgentStopRecord = { ...record, stages: [...record.stages, { stage: 'retire-commit', startedAt: commitAt, endedAt: commitAt, outcome: 'ok' }] }
    const cleanup = await Promise.allSettled([
      this.acp.unbind(agentSessionId),
      this.registry.commitStop(reservation, final).then(retired => { onRetired(); return retired })
    ])
    const stored = cleanup[1]?.status === 'fulfilled' ? cleanup[1].value : null
    if (cleanup[1]?.status === 'rejected') {
      // Inspect then shows how far the Stop got and that its retirement did not commit.
      const error = cleanup[1].reason, code = error instanceof AgentMuxError ? error.code : 'AGENT_STOP_FAILED', endedAt = Date.now()
      await this.registry.recordStopProgress(reservation, { operationId: record.operationId,
        stages: [...record.stages, { stage: 'retire-commit', startedAt: commitAt, endedAt, outcome: 'failed', errorCode: code }],
        failure: { stage: 'retire-commit', code, message: (error instanceof Error ? error.message : String(error)).slice(0, 1024), observedAt: endedAt } }).catch(() => {})
    }
    if (stored) {
      this.recovery.wake(agentSessionId)
      this.contextWindows.delete(session.run.runId)
      if (this.nativeConfigurations.get(agentSessionId)?.run.runId === session.run.runId) this.nativeConfigurations.delete(agentSessionId)
      this.runPids.delete(session.run.runId)
      if (!this.registry.has(agentSessionId) || sameRun(this.registry.get(agentSessionId).run, session.run)) {
        this.agentInputLanes.delete(agentSessionId)
      }
      this.publisher.publish({
        type: 'run-removed', agentSessionId, run: { ...session.run },
        evidence: { source: 'user', observedAt: stored.observedAt, run: { ...session.run } }
      })
    }
    const errors = cleanup.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length > 0) throw new AggregateError(errors, 'Agent stopped but Agent Session cleanup failed.')
    return { agentSessionId, expectedRun: { ...session.run }, operationId: final.operationId, lifecycleOperationId: final.lifecycleOperationId,
      admission, runtime: { ...final.runtime }, retiredAt: stored!.observedAt, stages: structuredClone(final.stages),
      ...(final.supersededResume ? { supersededResume: structuredClone(final.supersededResume) } : {}) }
  }

  /**
   * Read one Stop from its owner's exact rows only: the Session's reservation, its retirement and its
   * metadata. Nothing is started, stopped or claimed, and absence of a row is never read as stopped.
   */
  async inspectAgentStop(value: AgentMuxAgentStopIdentity): Promise<AgentMuxAgentStopInspection> {
    const { agentSessionId, expectedRun, operationId } = parseAgentStopIdentity(value)
    const [reservation, retired, metadata] = await Promise.all([this.store.readLifecycleReservation(agentSessionId),
      this.store.readRetiredAgentSession(agentSessionId), this.store.readMetadata(agentSessionId)])
    const base = { agentSessionId, expectedRun: { ...expectedRun }, observedAt: Date.now() }
    const matched = (actual: string | undefined) => operationId === undefined ? {} : { operationIdMatched: actual === operationId }
    if (reservation?.kind === 'stop' && reservation.expectedRun.runId === expectedRun.runId) {
      return { ...base, phase: 'stopping', canRetry: true, lifecycleOperationId: reservation.operationId, ...matched(reservation.progress?.operationId ?? reservation.operationId),
        ...(reservation.progress ? { stages: structuredClone(reservation.progress.stages) } : {}),
        ...(reservation.progress?.failure ? { failure: { ...reservation.progress.failure } } : {}),
        ...(reservation.supersededResume ? { supersededResume: structuredClone(reservation.supersededResume) } : {}) }
    }
    if (retired?.run.runId === expectedRun.runId && !metadata) {
      return { ...base, phase: 'retired', canRetry: false, retiredAt: retired.observedAt,
        ...(retired.stop ? { lifecycleOperationId: retired.stop.lifecycleOperationId, stages: structuredClone(retired.stop.stages), runtime: { ...retired.stop.runtime } } : {}),
        ...(retired.stop?.supersededResume ? { supersededResume: structuredClone(retired.stop.supersededResume) } : {}),
        ...matched(retired.stop?.operationId) }
    }
    if (reservation && reservation.kind !== 'stop') {
      const holder = { kind: reservation.kind, operationId: reservation.operationId }
      return { ...base, phase: 'unconfirmed', canRetry: false, holder }
    }
    if (metadata?.run.runId === expectedRun.runId && !reservation) return { ...base, phase: 'not-requested', canRetry: true, ...matched(undefined) }
    return { ...base, phase: 'unconfirmed', canRetry: false }
  }

  async bindAcp(agentSessionId: string, binding: AgentMuxAcpBinding): Promise<void> {
    this.requireConnected()
    const session = this.requireAgentSession(agentSessionId)
    if (this.providers.get(session.providerId).catalog.acpStrategy.kind !== 'adapter') {
      throw new AgentMuxError('Provider does not declare an ACP adapter.', 'ACP_UNSUPPORTED')
    }
    await this.acp.bind(agentSessionId, binding, session.run)
  }

  private async recoverStaleLifecycles(): Promise<void> {
    const reservations = await this.registry.claimStaleLifecycles()
    if (reservations.length === 0) return
    let unpreparedRuns: readonly CtxmuxAdapterRun[] | undefined
    for (const reservation of reservations) {
      if (reservation.kind === 'create' && reservation.preparedCreation) {
        try { await this.completePreparedCreate(reservation, await this.inspectPreparedCreation(reservation)) }
        catch (error) { this.publisher.publish({ type: 'agent-error', agentSessionId: reservation.agentSessionId,
          code: 'AGENT_CREATION_UNCONFIRMED', message: error instanceof Error ? error.message : String(error),
          lifecycle: lifecycleDiagnosticSource(reservation), failure: deliveryFailure(error),
          evidence: { source: 'agentmux', observedAt: Date.now() } }) }
        // A prepared fork owns an actual-or-unknown start, never an orphan authorized for killing.
        continue
      }
      if (reservation.kind === 'reopen') {
        try { await this.recovery.completePreparedReopen(reservation, await this.kernel.inspectCreation(reservation.operationId)) }
        catch (error) { this.publisher.publish({ type: 'agent-error', agentSessionId: reservation.agentSessionId,
          code: 'AGENT_REOPEN_UNCONFIRMED', message: error instanceof Error ? error.message : String(error),
          lifecycle: lifecycleDiagnosticSource(reservation), failure: deliveryFailure(error),
          evidence: { source: 'agentmux', observedAt: Date.now() } }) }
        continue
      }
      if (reservation.kind === 'resume' && reservation.restart && !reservation.preparedSession) {
        try { await this.store.recordRestartAdmission(reservation, 'restore')
          this.publisher.publish(lifecycleObserved(reservation, reservation.expectedRun, 'restart-accounting')) }
        catch (error) { this.publisher.publish({ type: 'agent-error', agentSessionId: reservation.agentSessionId,
          code: 'AGENT_RESTART_RECEIPT_UNCONFIRMED', message: `Original restart ${reservation.restart.request.operationId} could not be recovered: ${error instanceof Error ? error.message : String(error)}. The Session, Run and original requests are retained; inspect this original restart or explicitly close the exact Session to retain its history.`,
          lifecycle: lifecycleDiagnosticSource(reservation, 'restart-accounting'), failure: deliveryFailure(error),
          evidence: { source: 'agentmux', run: reservation.expectedRun, observedAt: Date.now() } }) }
        continue
      }
      if (reservation.kind === 'resume' && reservation.preparedSession) {
        try { await this.recovery.completePreparedResume(reservation) }
        catch (error) { this.publisher.publish({ type: 'agent-error', agentSessionId: reservation.agentSessionId,
          code: 'AGENT_CONTINUITY_UNCONFIRMED', message: String(error),
          lifecycle: lifecycleDiagnosticSource(reservation), failure: deliveryFailure(error),
          evidence: { source: 'agentmux', observedAt: Date.now() } }) }
        continue
      }
      if (reservation.kind === 'stop') {
        // An open Stop finishes through the same flow an explicit retry takes; its own failure stays
        // on its reservation for inspect and never blocks recovering the other Sessions.
        try { await this.stopAgent(reservation.agentSessionId, reservation.expectedRun) }
        catch (error) {
          this.publisher.publish({ type: 'agent-error', agentSessionId: reservation.agentSessionId, code: 'AGENT_STOP_UNCONFIRMED',
            message: `The open Stop ${reservation.progress?.operationId ?? reservation.operationId} could not finish: ${error instanceof Error ? error.message : String(error)}. The Session and its Stop are kept; stop it again to continue, or inspect it with agent stop inspect.`,
            failure: deliveryFailure(error), evidence: { source: 'agentmux', run: { ...reservation.expectedRun }, observedAt: Date.now() } })
        }
        continue
      }
      let retiredRuns: AgentMuxRunRef[] = []
      unpreparedRuns ??= await this.kernel.list()
      const candidates = unpreparedRuns.filter(
        (run) => run.lifecycleOperationId === reservation.operationId
      )
      for (const run of candidates) await this.retireUncommittedRun(run.runId)
      retiredRuns = candidates.map((run) => runRef(run.runId))
      await this.registry.releaseLifecycle(reservation, retiredRuns)
    }
  }

  private async recoverPendingInteractionResponses(runs: readonly CtxmuxAdapterRun[]): Promise<void> {
    for (const session of this.registry.list()) {
      const pending = session.pendingInteraction
      if (!pending || session.nativeSourceObservation) continue
      if (pending.request.evidence.source === 'acp') {
        // This reader's absent binding is not the original request's terminal
        // fact. Keep its exact request and durable unknown response inspectable.
        continue
      }
      if (pending.response?.acknowledged) {
        if (agentInteractionResponseSettled(pending)) this.publishSession(await this.clearPendingInteraction(session, pending.request.id))
        continue
      }
      const response = pending.response
      if (!response || pending.request.evidence.source !== 'native-hook' || pending.nativeInput) continue
      const run = runs.find(candidate => candidate.runId === session.run.runId)
      if (!run || run.acceptedInputBytes === null || run.acceptedInputBytes < response.inputByteRange.endByte) {
        this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
          code: 'AGENT_INTERACTION_UNCONFIRMED',
          message: 'The original typed response receipt is unconfirmed. It will not be replayed; continue in the original terminal.',
          evidence: { source: 'agentmux', observedAt: Date.now(), run: { ...session.run } } })
        continue
      }
      const normalized = normalizeAgentInteractionResponse(pending.request, response.value)
      const data = this.providers.get(session.providerId).planInteractionResponse(pending.request, normalized).data
      const reconcile = (current: AgentMuxAgentSession, currentRun: CtxmuxAdapterRun) => this.submitNativeInteractionResponse(
        current, currentRun, pending.request, normalized, digestInteractionResponse(normalized), response.operationId, data)
      try {
        if (run.state.type === 'running') await this.serializeAgentInput(session, reconcile, { kind: 'semantic', bytes: null, work: 'interaction-recovery' })
        else await reconcile(session, run)
      } catch (error) {
        // A missing or refused original operation is not proof that another input was our answer.
        this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
          code: 'AGENT_INTERACTION_UNCONFIRMED', message: `The original typed response receipt is unconfirmed: ${error instanceof Error ? error.message : String(error)} The original terminal remains available.`,
          evidence: { source: 'agentmux', observedAt: Date.now(), run: { ...session.run } } })
      }
    }
  }

  private async retireUncommittedRun(runId: string): Promise<void> {
    let run: CtxmuxAdapterRun
    try {
      run = await this.kernel.status(runId)
    } catch (error) {
      if (error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found') return
      throw error
    }
    if (run.state.type === 'running') await this.stopRunningRun(runId)
  }

  private async stopRunningRun(runId: string): Promise<void> {
    // 恢复期主动停掉的 uncommitted run 也是「我们关的」——记下意图，让其退出事件同样归为 user-stopped。
    this.stopRequestedRuns.add(runId)
    await this.kernel.stop(await this.kernel.prepareStop(runId))
  }

  private synchronizeAgentRuns(runs: readonly CtxmuxAdapterRun[]): void {
    const runsById = new Map(runs.map((run) => [run.runId, run]))
    for (const session of this.registry.list()) {
      const run = runsById.get(session.run.runId)
      if (run) this.assertAgentRun(session, run)
    }
  }

  private projectCurrentActivity(session: Pick<AgentMuxAgentSession, 'agentSessionId' | 'run' | 'nativeHandle' |
    'promptCompletionAdmission' | 'nativeSourceObservation' | 'nativeBinding' | 'providerId' | 'nativeSubagents' | 'semanticStatus'>): AgentCurrentActivity | undefined {
    const activity = this.nativeCurrentActivities.get(session.agentSessionId)
    const childrenUnconfirmed = agentSubagentActivityUnconfirmed(subagentScopeMatches(session.nativeSubagents, session) ? session.nativeSubagents : undefined, activity?.event.sourceId)
    if (activity?.fact && activity.runId === session.run.runId &&
        session.nativeHandle?.kind === 'provider' && activity.fact.nativeSessionId === session.nativeHandle.sessionId &&
        !this.endedRuns.has(session.run.runId)) {
      const fact = structuredClone(activity.fact)
      const semanticReplaces = activityEvidenceSupersedes(session.semanticStatus, fact) &&
        (fact.state !== 'active' || session.semanticStatus?.state !== 'working')
      // A later input admission consumes this turn's idle, never its ongoing activity: Claude may
      // merge that input into the running turn. The turn's own end then remains unconfirmed.
      if (semanticReplaces || activity.invalidated || childrenUnconfirmed ||
          fact.state === 'idle' && activity.admissionId !== session.promptCompletionAdmission?.submissionId ||
          nativeTargetSourceUnconfirmed(session) && session.nativeSourceObservation?.state !== 'unknown') {
        delete fact.interruption
        if (semanticReplaces || activity.invalidated || fact.state === 'idle' && activity.admissionId !== session.promptCompletionAdmission?.submissionId ||
            nativeTargetSourceUnconfirmed(session) && session.nativeSourceObservation?.state !== 'unknown') delete fact.mainState
        return { ...fact, state: 'unknown' }
      }
      if (fact.state === 'idle' && subagentScopeMatches(session.nativeSubagents, session) && agentHasActiveSubagents(session.nativeSubagents)) {
        return { ...fact, state: 'unknown', mainState: fact.mainState ?? 'idle' }
      }
      // A failed history/source observation cannot withdraw an independently accepted live fact.
      // Actual Hook source failures invalidate that exact live record at ingress instead.
      return fact
    }
    return undefined
  }

  /** Public projections overlay live Core observations without writing them to the Session store. */
  private projectSession(session: AgentMuxStoredAgentSession): AgentMuxAgentSession {
    const projected = cloneSession(session)
    const provider = this.providers.get(session.providerId)
    if (session.nativeActor && provider.managedAcp?.protocolId === session.nativeActor.protocolId &&
        provider.managedAcp.prepareInput && !this.endedRuns.has(session.run.runId)) projected.structuredPromptInput = true
    const contextWindow = this.contextWindows.get(session.run.runId)
    if (contextWindow && !this.endedRuns.has(session.run.runId) && this.acp.hasBinding(session.agentSessionId, session.run)) {
      projected.contextWindowUsage = { ...contextWindow }
    }
    const configuration = this.retainedNativeConfiguration(session)
    if (configuration && !this.endedRuns.has(session.run.runId)) projected.nativeConfiguration = structuredClone(configuration)
    const information = session.recoveryInformation
    if (information && sameRun(information.run, session.run) && !this.endedRuns.has(session.run.runId) &&
        information.snapshot.nativeSessionId === session.nativeHandle?.sessionId && information.actorId === session.nativeActor?.actorId) projected.nativeInformation = structuredClone(information.snapshot)
    const watch = this.nativeStatusWatches.get(session.agentSessionId)
    if (projected.semanticStatus?.source === 'native-transcript' && this.providers.get(session.providerId).observeSessionStatus &&
        (!watch || watch.key !== JSON.stringify([session.run.runId, session.nativeHandle]) || watch.unconfirmed)) {
      projected.semanticStatus = transitionAgentSemanticStatus(projected.semanticStatus, {
        state: 'running', source: 'native-transcript', observedAt: projected.semanticStatus.observedAt,
        ...(projected.semanticStatus.evidenceRevision === undefined ? {} : { evidenceRevision: projected.semanticStatus.evidenceRevision }) })
    }
    const currentActivity = this.projectCurrentActivity(session)
    if (currentActivity) projected.currentActivity = currentActivity
    const retained = session.recoveryActivity
    if (retained?.run.runId === session.run.runId && session.nativeHandle?.kind === 'provider' &&
        retained.nativeSessionId === session.nativeHandle.sessionId) {
      const { promptSubmissionId: _admission, ...original } = retained
      projected.mainSessionActivity = original.state !== 'unknown' && original.nativeTurnId
        ? { ...structuredClone(original), source: 'native-hook', state: original.state, nativeTurnId: original.nativeTurnId }
        : { ...structuredClone(original), source: 'native-hook', state: 'unknown' }
    }
    if (session.nativeHandle) projected.nativeHandlePersistence = this.registry.isDurabilityUnconfirmed(session.agentSessionId)
      ? 'unconfirmed' : 'confirmed'
    const frontend = this.terminalFrontendWatches.get(session.agentSessionId)?.frontend
    if (frontend && sameRun(frontend.run, session.run)) projected.terminalFrontend = structuredClone(frontend)
    const pending = projected.pendingInteraction
    if (pending?.request.evidence.source === 'acp' && !this.acp.hasPendingInteraction(pending.request)) {
      pending.request.responseUnavailableReason = 'The original ACP binding is unavailable to this reader. The request and any unknown response were retained; inspect the original operation or use its original connection.'
    }
    if (pending) {
      const requests = [pending.request, ...(pending.additionalRequests ?? [])]
      for (const request of requests) if (request.kind === 'permission' && request.permissionHook &&
          !request.permissionHook.closed && !this.hookServer.hasPermissionCallback(session.agentSessionId, session.run.runId, request.permissionHook.receiptId)) {
        request.responseUnavailableReason = 'The original permission Hook callback is no longer open. Use the original terminal; the decision will not be replayed.'
      }
    }
    const observation = this.currentHookIngressObservation(session)
    if (observation) projected.hookIngressObservation = structuredClone(observation)
    const delivery = this.hookServer.deliveryObservation(session.agentSessionId, session.run.runId)
    if (delivery) projected.hookDeliveryObservation = delivery
    return projected
  }

  private currentHookIngressObservation(session: AgentMuxStoredAgentSession): AgentMuxAgentSession['hookIngressObservation'] {
    const observation = this.hookIngressObservations.get(session.agentSessionId)
    if (!observation || !sameRun(observation.run, session.run) ||
        observation.nativeTarget && !sameNativeHandle(observation.nativeTarget, session.nativeHandle)) return undefined
    const { nativeTarget: _target, ...fact } = observation
    return fact
  }

  /** A delayed caller may report its own receipt, but cannot publish its old binding as current. */
  private publishSession(session: AgentMuxStoredAgentSession, observationOrigin?: AgentMuxObservationOrigin, local?: LocalSessionObservation): void {
    let current: AgentMuxStoredAgentSession
    try { current = this.registry.get(session.agentSessionId) }
    catch (error) { if (error instanceof AgentMuxError && error.code === 'UNKNOWN_AGENT_SESSION') return; throw error }
    this.sessionObservationRetries.prune({ session: current, epoch: this.connectionEpoch })
    const frontendWatch = this.terminalFrontendWatches.get(current.agentSessionId)
    if (frontendWatch && frontendWatch.key !== JSON.stringify([current.run.runId, current.nativeActor])) {
      frontendWatch.controller.abort(); this.terminalFrontendWatches.delete(current.agentSessionId)
    }
    this.recovery.observe(current)
    const projected = this.projectSession(current)
    if (local) {
      if (!sameRun(current.run, session.run)) return
      projected[local] = structuredClone(session[local]) as never
    }
    this.publisher.publish({ type: 'agent-session', session: projected,
      ...(local ? { [localSessionObservation]: local } : {}), ...(observationOrigin ? { observationOrigin } : {}) })
  }

  private observeHookRestoreFailure(session: AgentMuxStoredAgentSession, phase: 'listen' | 'binding', error: unknown): void {
    const current = this.registry.findByRun(session.run)
    if (!current || current.agentSessionId !== session.agentSessionId || this.endedRuns.has(session.run.runId) ||
        sessionObservationSource(current) !== sessionObservationSource(session)) return
    const code = error instanceof AgentMuxError ? error.code : (error as NodeJS.ErrnoException)?.code ?? 'HOOK_INGRESS_RESTORE_FAILED'
    this.hookIngressObservations.set(session.agentSessionId, { run: { ...session.run }, phase, code,
      message: `Native Hook observation could not restore its ${phase === 'listen' ? 'local listener' : 'original Run binding'}. ${error instanceof Error ? error.message : String(error)}`,
      observedAt: Date.now() })
    this.sessionObservationRetries.queue({ session, epoch: this.connectionEpoch }, 'hook')
    this.publishSession(current)
  }

  private settleHookRestore(session: Pick<AgentMuxAgentSession, 'agentSessionId' | 'run'>): void {
    const observation = this.hookIngressObservations.get(session.agentSessionId)
    if (!observation || !sameRun(observation.run, session.run) || observation.code === 'AGENT_NATIVE_ACTIVITY_UNAVAILABLE') return
    this.hookIngressObservations.delete(session.agentSessionId)
    const current = this.registry.findByRun(session.run)
    if (current?.agentSessionId === session.agentSessionId) {
      this.sessionObservationRetries.settle({ session: current, epoch: this.connectionEpoch }, 'hook')
      this.publishSession(current)
    }
  }

  /** Both native exit events and reconnected terminal facts release the same exact Hook owner. */
  private releaseEndedRunHook(run: AgentMuxRunRef, session?: AgentMuxStoredAgentSession): void {
    this.contextWindows.delete(run.runId)
    if (session && this.acp.hasBinding(session.agentSessionId, run)) {
      void this.acp.unbind(session.agentSessionId).catch(error => this.publisher.publish({ type: 'agent-error',
        agentSessionId: session.agentSessionId, code: 'ACP_BINDING_RELEASE_UNCONFIRMED',
        message: `The original ACP Run ended. Its observation connection could not be released: ${error instanceof Error ? error.message : String(error)}`,
        evidence: { source: 'agentmux', run: { ...run }, observedAt: Date.now() } }))
    }
    const binding = this.hookBindings.get(run.runId)
    this.forgetHookBinding(run.runId)
    if (binding) void binding.close().catch(error => this.publisher.publish({ type: 'agent-error',
      ...(session ? { agentSessionId: session.agentSessionId } : {}), code: 'HOOK_BINDING_RELEASE_UNCONFIRMED',
      message: `The original Run ended, but draining its Hook binding is unconfirmed. ${error instanceof Error ? error.message : String(error)}`,
      evidence: { source: 'agentmux', run: { ...run }, observedAt: Date.now() } }))
    if (session) {
      this.hookIngressObservations.delete(session.agentSessionId)
      this.sessionObservationRetries.cancel(session.agentSessionId)
    }
  }

  /** One in-flight binding restoration per exact Run; no independent reconnect or input owner. */
  private restoreHookBinding(session: AgentMuxStoredAgentSession): Promise<void> {
    if (this.reopensDisposed) return Promise.resolve()
    const target = { session, epoch: this.connectionEpoch }
    const source = sessionObservationSource(session), previous = this.hookRestorations.get(session.run.runId)
    if (previous) return previous.epoch === target.epoch && previous.source === source ? previous.pending :
      previous.pending.then(() => this.restoreHookBinding(session))
    const current = (): boolean => this.currentSessionObservation(target)
    const restoring = (async () => {
      try { await this.hookServer.start() }
      catch (error) { if (current()) this.observeHookRestoreFailure(session, 'listen', error); return }
      if (!current()) return
      const retained = this.hookBindings.get(session.run.runId)
      if (retained) {
        try {
          const observation = this.currentHookIngressObservation(session)
          if (observation?.phase === 'binding') {
            await retained.bindRun(session.run.runId)
          }
          if (!current()) return
          this.settleHookRestore(session)
        } catch (error) { if (current()) this.observeHookRestoreFailure(session, 'binding', error) }
        return
      }
      let binding: AgentHookBinding | undefined
      try {
        binding = this.hookServer.createBinding(session.agentSessionId, session.providerId, session.hookBindingId, session.hookToken)
        await binding.bindRun(session.run.runId)
        if (!current()) {
          await binding.close()
          return
        }
        this.activateHookBinding(session.run.runId, binding)
        this.settleHookRestore(session)
      } catch (error) {
        if (current()) this.observeHookRestoreFailure(session, 'binding', error)
        try { await binding?.close() }
        catch (releaseError) { if (current()) this.observeHookRestoreFailure(session, 'binding', releaseError) }
      }
    })().finally(() => { if (this.hookRestorations.get(session.run.runId)?.pending === restoring) this.hookRestorations.delete(session.run.runId) })
    this.hookRestorations.set(session.run.runId, { source, epoch: target.epoch, pending: restoring })
    return restoring
  }

  private async tryRestoreHookIngress(runs: readonly CtxmuxAdapterRun[]): Promise<void> {
    const live = new Set(runs.filter(run => run.state.type === 'running').map(run => run.runId))
    for (const [id, observation] of this.hookIngressObservations) {
      if (this.registry.findByRun(observation.run)?.agentSessionId !== id) this.hookIngressObservations.delete(id)
    }
    await Promise.all(this.registry.list().filter(session => live.has(session.run.runId)).map(session => this.restoreHookBinding(session)))
  }

  private async requireHookIngressOwner(): Promise<void> {
    if (this.hookServer.isRunning()) return
    try {
      await this.hookServer.start()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
        throw new AgentMuxError(
          'Another AgentMux client owns the Hook ingress required for this lifecycle operation.',
          'HOOK_INGRESS_BUSY'
        )
      }
      throw error
    }
  }

  private assertAgentRun(session: AgentMuxAgentSession, run: CtxmuxAdapterRun, durableSessions?: readonly AgentMuxAgentSession[]): void {
    const matching = durableSessions?.filter(candidate => sameRun(candidate.run, runRef(run.runId)))
    const resolved = matching ? matching.length === 1 ? matching[0] : undefined
      : this.registry.resolve({ kind: 'run', run: runRef(run.runId) })
    if (
      !sameRun(session.run, runRef(run.runId)) ||
      resolved?.agentSessionId !== session.agentSessionId ||
      run.workspacePath !== session.workspacePath
    ) {
      throw new AgentMuxError('Run no longer matches the Agent Session.', 'AGENT_SESSION_RUN_MISMATCH')
    }
  }

  private async requireCurrentAgentRun(session: AgentMuxAgentSession, durableSessions?: readonly AgentMuxAgentSession[]): Promise<CtxmuxAdapterRun> {
    let run: CtxmuxAdapterRun
    try {
      run = await this.kernel.status(session.run.runId)
    } catch (error) {
      if (error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found') {
        const missing = new AgentMuxError('Agent Session points to a Run that is no longer available.', 'STALE_AGENT_SESSION_BINDING', error.detail)
        missing.cause = error
        throw missing
      }
      throw error
    }
    this.assertAgentRun(session, run, durableSessions)
    return run
  }

  private agentSessionStorePath(): string | undefined {
    // Only a file-backed store has a durable path worth telling spawned processes about. A memory store
    // (checkHost probes, tests) has none, and the CLI reaching it would be meaningless — leave the
    // variable unset so nothing is misdirected.
    return this.store instanceof AgentMuxFileAgentSessionStore ? this.store.path : undefined
  }

  private agentEnvironment(
    environment: Readonly<Record<string, string>>,
    agentSessionId: string,
    providerId: AgentProviderId,
    executorId: AgentExecutorId,
    binding: AgentHookBinding,
    lifecycleOperationId: string,
    capability: string,
    launchHooksReady = true
  ): Record<string, string> {
    const provider = this.providers.get(providerId)
    // usage 与 eventNameSource 均从 catalog/hook 声明注入轻量元数据，不让子进程导入注册表。
    // launch/resume 贡献当前声明，并在 flag/generated-code/source absent 时清除继承的旧 payload 声明。
    const usage = provider.catalog.capabilities.usage
    const source = provider.hook.eventNameSource
    const retainedRuntime = provider.hook.launchCarried || provider.hook.retainedRuntime
    const resolved: Record<string, string> = {
      ...terminalEnvironment({ ...environment, AGENTMUX_MESSAGE_QUEUE_PATH: this.messageQueue.path }, this.agentSessionStorePath()),
      AGENTMUX_RPC_ENDPOINT: `unix:${this.controlSocketPath}`,
      AGENTMUX_HOOK_URL: binding.endpoint.url,
      AGENTMUX_HOOK_TOKEN: binding.endpoint.token,
      AGENTMUX_AGENT_SESSION_ID: agentSessionId,
      AGENTMUX_PROVIDER_ID: providerId,
      AGENTMUX_EXECUTOR_ID: executorId,
      AGENTMUX_LIFECYCLE_OPERATION_ID: lifecycleOperationId,
      // 这枚凭证是这个 Agent 说话时的身份证明。Session 元数据只留 hash；准确的
      // 私有 prepared Run 保留原完整环境用于核对，不进入公开投影。公开的
      // AGENTMUX_AGENT_SESSION_ID 只是上下文提示，改一下就能冒充，故不能用于认证。
      AGENTMUX_AGENT_CAPABILITY: capability,
      ...(usage ? { AGENTMUX_USAGE_TRANSCRIPT_FORMAT: usage.transcriptFormat } : {}),
      AGENTMUX_HOOK_USAGE_EVENTS: JSON.stringify(provider.hook.usageFinalizationEvents ?? []),
      ...(source?.kind === 'payload' ? { AGENTMUX_HOOK_PAYLOAD_KEY: source.payloadKey } : {}),
      ...retainedHookEnvironment(retainedRuntime === true, launchHooksReady, retainedRuntime ? this.hookRuntime : undefined)
    }
    if (source?.kind !== 'payload') {
      delete resolved.AGENTMUX_HOOK_PAYLOAD_KEY
    }
    if (source?.kind === 'flag') {
      resolved.AGENTMUX_HOOK_EVENT_NAME_SOURCE = 'flag'
    } else {
      delete resolved.AGENTMUX_HOOK_EVENT_NAME_SOURCE
    }
    return resolved
  }

  /**
   * A capability timeout or changed retained input boundary does not revoke a healthy Run.
   *
   * 四个调用点里有三个（connect 循环、launch、resume）过去把任何握手错误都当成致命：connect
   * 会 `kernel.disconnect()` 拆掉整条连接，launch/resume 会回滚——**用一次慢探测杀掉一个刚
   * 启动好的、健康的 Agent**。超时与旧握手输入边界变化只保留能力未知；其余错误拒绝这次观察。
   *
   * 降级时做两件事，一件都不能少：
   * 1. 从 daemon 播种输入游标（与无握手 provider 同一条兜底），否则首条 prompt 的栅栏起点是错的。
   * 2. 发一条 agent-session 事件把降级说出去。**绝不静默**——静默降级本身就是原则 11 的违例，
   *    用户必须看得见自己在降级状态里。
   *
   * 绝不做的一件事：伪造受据。没送出 `[?0u` 就不写 `acknowledged: true`，`terminalHandshake`
   * 保持未设（状态＝未知，而不是编一个）。伪造会撞上 `acceptedInputBytes >= endByte` 的断言，
   * 并污染崩溃恢复的幂等性。
   */
  private async ensureTerminalHandshakeOrDegrade(
    requestedSession: AgentMuxStoredAgentSession,
    knownRun?: CtxmuxAdapterRun
  ): Promise<AgentMuxStoredAgentSession> {
    try {
      return await this.ensureTerminalHandshake(requestedSession, knownRun)
    } catch (error) {
      // Any exact-Run disappearance during attach, boundary status, or capability Input is a real
      // failure for this Session but not a reason to guess that an unrelated Session is unhealthy.
      // Normalize it before classification so `open()` can contain the blast radius per Session.
      error = mapVanishedTerminalHandshakeRun(error)
      const outcome = classifyTerminalHandshakeFailure(error)
      if (outcome.kind === 'abort') throw error
      // A timeout is only degradable while the exact Run is still alive. The Run returned by
      // `list()`/`start()` is a useful hint, but it may already be stale by the time the timer fires;
      // ask CtxMux for the authoritative state before allowing the lifecycle to continue.
      const run = await this.requireRunningTerminalHandshakeRun(requestedSession)
      const cursor = degradedInputCursor(run.acceptedInputBytes)
      if (cursor === undefined) {
        // Without the daemon cursor we cannot fence the next input write. This is a broken CtxMux
        // contract, not a Provider capability timeout, so fail closed instead of guessing zero.
        throw new AgentMuxError(
          'CtxMux omitted its accepted Input byte cursor while terminal capability was degraded.',
          'CTXMUX_INPUT_CURSOR_MISSING'
        )
      }
      const observedAt = Date.now()
      const degraded: AgentTerminalCapabilityState = {
        state: 'unknown',
        mode: 'degraded',
        reason: outcome.reason === 'capability-query-timeout' ? 'handshake-timeout' : 'handshake-unconfirmed',
        ...(outcome.reason === 'handshake-unconfirmed' ? { diagnostic: {
          code: error instanceof AgentMuxError ? error.code : AGENT_TERMINAL_HANDSHAKE_UNCONFIRMED,
          message: error instanceof Error ? error.message : String(error)
        } } : {}),
        run: { ...requestedSession.run },
        observedAt
      }
      let next: AgentMuxStoredAgentSession
      let local: LocalSessionObservation | undefined
      try {
        next = await this.persistTerminalCapabilityState(requestedSession, degraded)
      } catch (error) {
        // The Store is an observability/continuity surface, not the Agent's input transport. A
        // transient lock, disk, or permission failure must not make create/resume roll back a Run
        // that CtxMux just proved is still running. Keep the marker for this call only, and report
        // that it cannot survive a restart. Identity/data conflicts remain fatal below: returning a
        // marker for a different Session would be worse than blocking honestly.
        if (
          error instanceof AgentMuxError &&
          ['STALE_AGENT_SESSION', 'UNKNOWN_AGENT_SESSION', 'STALE_AGENT_SESSION_BINDING',
            'AGENT_SESSION_BUSY', 'INVALID_AGENT_SESSION_STORE'].includes(error.code)
        ) {
          throw error
        }
        const canonical = this.requireAgentSession(requestedSession.agentSessionId)
        if (!sameRun(canonical.run, requestedSession.run)) {
          throw new AgentMuxError(
            'Agent Session changed while terminal capability degradation was being persisted.',
            'STALE_AGENT_SESSION'
          )
        }
        // A concurrent acknowledgement is stronger evidence than this timeout. Preserve it if the
        // Store did manage to apply that other write; only attach an ephemeral marker to an otherwise
        // unacknowledged canonical Session.
        next = canonical.terminalHandshake?.acknowledged
          ? canonical
          : {
              ...structuredClone(canonical),
              terminalCapability: structuredClone(degraded),
              updatedAt: Math.max(canonical.updatedAt, degraded.observedAt)
            }
        if (!canonical.terminalHandshake?.acknowledged) {
          local = 'terminalCapability'
          this.publisher.publish({
            type: 'agent-error',
            // Deliberately omit agentSessionId. The renderer's agent-error reducer treats a scoped
            // error as a semantic Agent failure; this is only a Store diagnostic and the Agent remains
            // healthy. The adjacent agent-session projection carries the actionable marker.
            code: AGENT_TERMINAL_CAPABILITY_PERSIST_FAILED,
            message: `Terminal capability degradation could not be persisted; continuing with an in-memory warning. ${
              error instanceof Error ? error.message : String(error)
            }`,
            evidence: {
              source: 'user',
              observedAt,
              run: { ...requestedSession.run }
            }
          })
        }
      }
      // The session event is the Core-owned projection seam consumed by Desktop. Do not surface this
      // as an ordinary agent-error: the Agent is still healthy and must not be painted as failed.
      this.publishSession(next, undefined, local)
      return next
    }
  }

  /**
   * Resolve the Run state after a degradable timeout. A stale `knownRun` must never turn an exited
   * Agent into a supposedly live degraded Session.
   */
  private async requireRunningTerminalHandshakeRun(
    session: AgentMuxStoredAgentSession
  ): Promise<CtxmuxAdapterRun> {
    let run: CtxmuxAdapterRun
    try {
      run = await this.kernel.status(session.run.runId)
    } catch (error) {
      // A timeout raced with Run removal. Keep this branch in the same fatal bucket as an observed
      // exited state; callers must not leak a transport-specific `run_not_found` through the
      // handshake contract or accidentally treat a missing Run as a healthy degraded Agent.
      if (error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found') {
        throw mapVanishedTerminalHandshakeRun(error)
      }
      throw error
    }
    this.assertAgentRun(session, run)
    if (run.state.type !== 'running') {
      throw new AgentMuxError(
        'Agent Run exited before its terminal capability query was observed.',
        AGENT_TERMINAL_HANDSHAKE_FAILED
      )
    }
    return run
  }

  private async persistTerminalCapabilityState(
    requestedSession: AgentMuxStoredAgentSession,
    degraded: AgentTerminalCapabilityState
  ): Promise<AgentMuxStoredAgentSession> {
    return await this.updateExactAgentSession(
      requestedSession.agentSessionId,
      requestedSession.run,
      (current) => {
        // A concurrent handshake may have acknowledged while the timeout was being classified. Its
        // receipt is stronger evidence; clear the stale degraded marker and preserve the receipt.
        if (current.terminalHandshake?.acknowledged) {
          if (!current.terminalCapability) return current
          const next = { ...current }
          delete next.terminalCapability
          return { ...next, updatedAt: Math.max(next.updatedAt, degraded.observedAt) }
        }
        if (
          current.terminalCapability &&
          current.terminalCapability.observedAt >= degraded.observedAt
        ) return current
        return {
          ...current,
          terminalCapability: structuredClone(degraded),
          updatedAt: Math.max(current.updatedAt, degraded.observedAt)
        }
      }
    )
  }

  private async clearTerminalCapability(
    requestedSession: AgentMuxStoredAgentSession
  ): Promise<AgentMuxStoredAgentSession> {
    if (!requestedSession.terminalCapability) return requestedSession
    const next = await this.updateExactAgentSession(
      requestedSession.agentSessionId,
      requestedSession.run,
      (current) => {
        if (!current.terminalCapability) return current
        const cleared = { ...current }
        delete cleared.terminalCapability
        return { ...cleared, updatedAt: Math.max(cleared.updatedAt, Date.now()) }
      }
    )
    if (next !== requestedSession) {
      this.publishSession(next)
    }
    return next
  }

  private async ensureTerminalHandshake(
    requestedSession: AgentMuxStoredAgentSession,
    knownRun?: CtxmuxAdapterRun
  ): Promise<AgentMuxStoredAgentSession> {
    const provider = this.providers.get(requestedSession.providerId)
    const handshake = provider.terminalHandshake
    if (!handshake) {
      return await this.clearTerminalCapability(
        this.requireAgentSession(requestedSession.agentSessionId)
      )
    }

    const session = this.requireAgentSession(requestedSession.agentSessionId)
    if (!sameRun(session.run, requestedSession.run)) {
      throw new AgentMuxError(
        'Agent Session changed before terminal handshake completed.',
        'STALE_AGENT_SESSION'
      )
    }
    // A prior timeout is durable evidence that this exact Run's capability is unknown. Do not arm a
    // second ten-second observer on every reconnect/prompt; the Run remains usable and its input
    // fencing is owned by CtxMux. A later Run gets a fresh field (resume clears it below).
    if (
      session.terminalCapability &&
      !session.terminalHandshake?.acknowledged
    ) {
      return session
    }
    const frontendReconnect = session.continuity?.frontendReconnect
    if (session.nativeActor?.frontendControl && !session.terminalHandshake) await this.observeInitialTerminalFrontend(session)
    const observedFrontend = this.terminalFrontendWatches.get(session.agentSessionId)?.frontend
    const frontendId = frontendReconnect?.frontendId ?? session.terminalHandshake?.frontendId ??
      (!session.terminalHandshake && observedFrontend && sameRun(observedFrontend.run, session.run) && observedFrontend.state !== 'unknown' ? observedFrontend.frontendId : undefined)
    const outputAfterByte = frontendReconnect?.frontendId ? frontendReconnect.outputAfterByte : session.terminalHandshake?.outputAfterByte ?? 0
    const operationId = terminalHandshakeOperationIdentity(
      session.providerId,
      session.run.runId,
      handshake,
      frontendId
    )
    const initialReadinessId = terminalInitialPromptReadinessIdentity(session, operationId)
    const responseBytes = Buffer.byteLength(handshake.response)
    const assertState = (value: NonNullable<AgentMuxAgentSession['terminalHandshake']>): void => {
      if (
        value.run.runId !== session.run.runId ||
        value.operationId !== operationId ||
        value.inputByteRange.endByte - value.inputByteRange.startByte !== responseBytes
      ) {
        throw new AgentMuxError(
          'Persisted terminal handshake does not match the Provider and exact Run.',
          'AGENT_TERMINAL_HANDSHAKE_STATE_INVALID'
        )
      }
    }
    const observeReadiness = (current: AgentMuxStoredAgentSession): void => {
      if (!provider.terminalPromptRender) return
      const readiness = current.terminalPromptReadiness
      if (!readiness) return
      if (
        readiness.source === 'initial-composer' &&
        readiness.id !== initialReadinessId
      ) {
        throw new AgentMuxError(
          'Initial terminal prompt readiness does not match the Provider and exact Run.',
          'AGENT_TERMINAL_HANDSHAKE_STATE_INVALID'
        )
      }
      // A native end can be consumed without a physical composer observation.
      if (readiness.readyThroughByte === undefined) {
        this.promptSubmission.observeReadiness(current, readiness)
      }
    }
    if (session.terminalHandshake) {
      assertState(session.terminalHandshake)
      if (session.terminalHandshake.acknowledged) {
        if (
          knownRun?.acceptedInputBytes !== null &&
          knownRun?.acceptedInputBytes !== undefined &&
          knownRun.acceptedInputBytes < session.terminalHandshake.inputByteRange.endByte
        ) {
          throw new AgentMuxError(
            'CtxMux Input cursor precedes the persisted terminal handshake receipt.',
            'AGENT_TERMINAL_HANDSHAKE_STATE_INVALID'
          )
        }
        const readySession = session.terminalCapability
          ? await this.clearTerminalCapability(session)
          : session
        observeReadiness(readySession)
        return readySession
      }
      // A retained unacknowledged reply is not a new write. Later input cannot
      // acknowledge it, and changing its boundary would replay it after that input.
      const currentRun = await this.requireRunningTerminalHandshakeRun(session)
      if (currentRun.acceptedInputBytes !== session.terminalHandshake.inputByteRange.startByte) {
        throw new AgentMuxError(
          `The original terminal capability reply remains unconfirmed at input byte ${session.terminalHandshake.inputByteRange.startByte}; the exact Run is now at ${currentRun.acceptedInputBytes ?? 'unknown'}. Its original operation and receipt are retained without replay.`,
          AGENT_TERMINAL_HANDSHAKE_UNCONFIRMED
        )
      }
    }

    let startupOutput = ''
    let tail = ''
    let queryObserved = false
    let resolveQuery!: () => void
    let rejectQuery!: (error: Error) => void
    const query = new Promise<void>((resolve, reject) => {
      resolveQuery = resolve
      rejectQuery = reject
    })
    const observe = (data: string): void => {
      startupOutput = `${startupOutput}${data}`.slice(-8192)
      if (queryObserved) return
      const candidate = `${tail}${data}`
      if (candidate.includes(handshake.query)) {
        queryObserved = true
        resolveQuery()
        return
      }
      tail = candidate.slice(-Math.max(0, handshake.query.length - 1))
    }
    const unsubscribe = this.publisher.onEvent((event) => {
      if (frontendId) return // This generation uses its own scoped ordered observer below.
      if (event.type !== 'terminal-output' && event.type !== 'process-state') return
      if (event.run.runId !== session.run.runId) return
      if (event.type === 'terminal-output') {
        const range = event.evidence.outputByteRange
        if (range.endByte > outputAfterByte) observe(new TextDecoder().decode(event.dataBytes.subarray(Math.max(0, outputAfterByte - range.startByte))))
      } else if (event.state !== 'running') {
        rejectQuery(new AgentMuxError(
          'Agent Run exited before its terminal capability query was observed.',
          AGENT_TERMINAL_HANDSHAKE_FAILED
        ))
      }
    })
    const timer = setTimeout(() => {
      rejectQuery(new AgentMuxError(
        'Timed out waiting for the Provider terminal capability query.',
        AGENT_TERMINAL_HANDSHAKE_TIMEOUT
      ))
    }, TERMINAL_HANDSHAKE_TIMEOUT_MS)
    let attached = false
    let frontendObservation: Awaited<ReturnType<CtxmuxRunAdapter['observeOutput']>> | undefined
    try {
      // A live terminal already owns the client Attachment. Observe this bounded
      // handshake independently; never replace or detach that user's output lane.
      const attachment = frontendId
        ? frontendObservation = await this.kernel.observeOutput(session.run.runId, outputAfterByte, event => {
          if (event.type === 'data') observe(event.data)
          else if (event.type === 'exit') rejectQuery(new AgentMuxError('The original Run ended during frontend handshake.', AGENT_TERMINAL_HANDSHAKE_FAILED))
          else if (event.type === 'error') rejectQuery(event.error)
          else if (event.type === 'gap') rejectQuery(new AgentMuxError('The new frontend query observation has an output Gap. The original Run and input are retained.', AGENT_TERMINAL_HANDSHAKE_UNCONFIRMED))
        })
        : await this.kernel.attach(session.run.runId, outputAfterByte)
      attached = !frontendId
      for (const event of attachment.replay) observe(event.data)
      this.assertAgentRun(session, attachment.run)
      if (!queryObserved && attachment.run.state.type !== 'running') {
        rejectQuery(terminalHandshakeExitError(attachment.run, startupOutput))
      }
      if (!queryObserved) await query

      // Query observation must stay outside the input lane: native protocol
      // replies are themselves input. Only claim/write/receipt serialize here.
      return await this.serializeAgentInput(session, async (_current, boundaryRun) => {
        const startByte = boundaryRun.acceptedInputBytes
        if (startByte === null) {
          throw new AgentMuxError(
            'CtxMux omitted its accepted Input byte cursor.',
            'CTXMUX_INPUT_CURSOR_MISSING'
          )
        }

        const claimHandshake = (current: AgentMuxStoredAgentSession): AgentMuxStoredAgentSession => {
          if (current.terminalHandshake) {
            assertState(current.terminalHandshake)
            return current
          }
          let initialReadiness = current.terminalPromptReadiness?.source === 'initial-composer'
            ? current.terminalPromptReadiness
            : undefined
          // The original unopened composer was prepared before its generation existed.
          // Bind only that unconsumed intent alongside this new exact query claim;
          // an existing ACK or any consumed readiness is never rewritten.
          if (frontendId && initialReadiness && initialReadiness.readyThroughByte === undefined &&
              initialReadiness.consumedBySubmissionId === undefined && initialReadiness.id === terminalInitialPromptReadinessIdentity(current,
                terminalHandshakeOperationIdentity(current.providerId, current.run.runId, handshake))) {
            initialReadiness = { ...initialReadiness, id: initialReadinessId }
          }
          if (
            initialReadiness &&
            (
              initialReadiness.id !== initialReadinessId ||
              initialReadiness.readyThroughByte !== undefined ||
              initialReadiness.consumedBySubmissionId !== undefined
            )
          ) {
            throw new AgentMuxError(
              'Initial terminal prompt readiness is invalid before handshake acknowledgement.',
              'AGENT_TERMINAL_HANDSHAKE_STATE_INVALID'
            )
          }
          const next: AgentMuxStoredAgentSession = {
            ...current,
            terminalHandshake: {
              run: { ...current.run },
              operationId,
              ...(frontendId ? { frontendId, outputAfterByte } : {}),
              inputByteRange: {
                startByte,
                endByte: startByte + responseBytes
              },
              acknowledged: false
            },
            ...(initialReadiness
              ? {
                  terminalPromptReadiness: {
                    ...initialReadiness,
                    outputCursorBytes: boundaryRun.latestOutputBytes
                  }
                }
              : {}),
            updatedAt: Date.now()
          }
          delete next.terminalCapability
          return next
        }
        let claimed: AgentMuxStoredAgentSession
        try {
          claimed = await this.registry.update(
            session.agentSessionId,
            session.run,
            claimHandshake
          )
        } catch (error) {
          if (!(error instanceof AgentMuxError) || error.code !== 'STALE_AGENT_SESSION') throw error
          await this.registry.load(session.hostId)
          const canonical = this.requireAgentSession(session.agentSessionId)
          if (!sameRun(canonical.run, session.run)) {
            throw new AgentMuxError(
              'Agent Session changed while adopting its terminal handshake.',
              'STALE_AGENT_SESSION'
            )
          }
          claimed = canonical.terminalHandshake
            ? canonical
            : await this.registry.update(
                session.agentSessionId,
                session.run,
                claimHandshake
              )
        }
        const state = claimed.terminalHandshake
        if (!state) {
          throw new AgentMuxError(
            'Terminal handshake claim was not persisted.',
            'AGENT_TERMINAL_HANDSHAKE_STATE_INVALID'
          )
        }
        assertState(state)
        if (state.acknowledged) {
          const currentRun = await this.kernel.status(session.run.runId)
          this.assertAgentRun(session, currentRun)
          const acceptedInputBytes = currentRun.acceptedInputBytes
          if (acceptedInputBytes === null || acceptedInputBytes < state.inputByteRange.endByte) {
            throw new AgentMuxError(
              'CtxMux Input cursor precedes the persisted terminal handshake receipt.',
              'AGENT_TERMINAL_HANDSHAKE_STATE_INVALID'
            )
          }
          observeReadiness(claimed)
          return claimed
        }

        const accepted = await this.kernel.input(session.run.runId, {
          ownerInstanceId: this.kernel.identity().daemonInstanceId,
          operationId: state.operationId,
          expectedByte: state.inputByteRange.startByte,
          data: handshake.response
        })
        if (
          accepted.appliedByteRange.startByte !== state.inputByteRange.startByte ||
          accepted.appliedByteRange.endByte !== state.inputByteRange.endByte ||
          accepted.run.acceptedInputBytes === null ||
          accepted.run.acceptedInputBytes < state.inputByteRange.endByte
        ) {
          throw new AgentMuxError(
            'CtxMux terminal handshake receipt does not match the persisted Input claim.',
            'AGENT_TERMINAL_HANDSHAKE_RECEIPT_MISMATCH'
          )
        }
        const acknowledgeHandshake = (
          current: AgentMuxStoredAgentSession
        ): AgentMuxStoredAgentSession => {
          if (!current.terminalHandshake) {
            throw new AgentMuxError(
              'Terminal handshake claim disappeared before acknowledgement.',
              'AGENT_TERMINAL_HANDSHAKE_STATE_INVALID'
            )
          }
          assertState(current.terminalHandshake)
          if (current.terminalHandshake.acknowledged) return current
          const next: AgentMuxStoredAgentSession = {
            ...current,
            terminalHandshake: {
              ...current.terminalHandshake,
              acknowledged: true
            },
            updatedAt: Date.now()
          }
          delete next.terminalCapability
          return next
        }
        let ready: AgentMuxStoredAgentSession
        try {
          ready = await this.registry.update(
            session.agentSessionId,
            session.run,
            acknowledgeHandshake
          )
        } catch (error) {
          if (!(error instanceof AgentMuxError) || error.code !== 'STALE_AGENT_SESSION') throw error
          await this.registry.load(session.hostId)
          const canonical = this.requireAgentSession(session.agentSessionId)
          if (!sameRun(canonical.run, session.run)) {
            throw new AgentMuxError(
              'Agent Session changed while adopting its terminal handshake acknowledgement.',
              'STALE_AGENT_SESSION'
            )
          }
          ready = canonical.terminalHandshake?.acknowledged
            ? canonical
            : await this.registry.update(
                session.agentSessionId,
                session.run,
                acknowledgeHandshake
              )
        }
        observeReadiness(ready)
        return ready
      }, { kind: 'protocol', bytes: responseBytes })
    } catch (error) {
      if (error instanceof AgentMuxError && (
        error.code === AGENT_TERMINAL_HANDSHAKE_FAILED ||
        error.code === AGENT_TERMINAL_HANDSHAKE_TIMEOUT ||
        error.code === 'STALE_AGENT_SESSION'
      )) {
        // Reuse this handshake's Attachment; never attach another live consumer for diagnostics.
        // A failed state read cannot replace the original failure with a guessed exit fact.
        let exitedRun: CtxmuxAdapterRun | undefined
        try {
          const observed = await this.kernel.status(session.run.runId)
          this.assertAgentRun(session, observed)
          if (observed.state.type !== 'running') exitedRun = observed
        } catch {}
        if (exitedRun) throw terminalHandshakeExitError(exitedRun, startupOutput)
      }
      throw error
    } finally {
      clearTimeout(timer)
      unsubscribe()
      await frontendObservation?.close().catch(() => {})
      if (attached) {
        try {
          await this.kernel.detach(session.run.runId)
        } catch {}
      }
    }
  }

  private async recordPromptMessageAfterSideEffect(
    session: AgentMuxAgentSession,
    operationId: string,
    title: string,
    message: AgentPromptMessageContent,
    status: 'complete' | 'failed' = 'complete',
    inputRef?: AgentPromptInputKey,
    inputOwner?: 'launch',
    declaredTrigger?: AmuxTriggerKind
  ): Promise<void> {
    const now = Date.now()
    if (message.systemContext) await this.recordMessageAfterSideEffect(session, `system-context:${operationId}`,
      'AgentMux context', message.systemContext, now, 'agentmux', { status, ...(message.a2aNotificationId ? { a2aNotificationId: message.a2aNotificationId, ...(inputRef ? { inputRef } : {}) } : {}) })
    if (message.userContent && message.authorExternal && inputRef?.kind === 'message') {
      const evidence = { source: 'user' as const, observedAt: now, run: session.run }
      try {
        const saved = await this.messageQueue.inspectInput({ key: inputRef })
        if (saved?.intent.source.kind === 'message') {
          const receipt = await this.inspectAgentInput({ key: inputRef })
          if (receipt) await this.publishInputReceipt(receipt)
          return
        }
        const submitted = await this.messageQueue.readByMessageId(inputRef.messageId)
        if (!submitted || submitted.envelope.sender.kind !== 'external' || !isDeepStrictEqual(submitted.envelope.sender, message.authorExternal)) throw new AgentMuxError('Submitted input does not match its original external author.', 'EXTERNAL_RECORD_CONFLICT')
        const recordId = externalConversationRecordId(message.authorExternal), original = await this.readCurrentCapturedRecord(session.agentSessionId, recordId)
        if (original && (original.item.content !== submitted.envelope.body || !original.item.authorExternal || !isDeepStrictEqual(externalConversationAuthor(original.item.authorExternal), externalConversationAuthor(message.authorExternal)))) throw new AgentMuxError('Submitted input does not match the original recorded group message.', 'EXTERNAL_RECORD_CONFLICT')
        const item: AgentTimelineItem = original?.item ?? { id: recordId, agentSessionId: session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete', createdAt: now, updatedAt: now, title: 'External message', content: submitted.envelope.body, publicContent: 'confirmed', authorExternal: message.authorExternal, ...(message.sourceChannel ? { sourceChannel: message.sourceChannel } : {}) }
        await this.persistAndPublishTimeline({ type: 'upsert', agentSessionId: session.agentSessionId, item: { ...item, inputRef, updatedAt: now } }, { source: 'user', observedAt: now, run: session.run }, session.hostId)
      } catch (error) {
        this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
          code: error instanceof AgentMuxError ? error.code : 'AGENT_TIMELINE_PERSIST_FAILED',
          message: error instanceof Error ? error.message : String(error), evidence })
      }
      return
    }
    // The continuity owner already holds its original launch producer. It is not
    // a journal input, and an unrelated journal observation cannot gate its body.
    if (message.userContent && message.authorHuman && inputRef?.kind === 'prompt' && inputOwner !== 'launch') {
      try {
        const saved = await this.messageQueue.inspectInput({ key: inputRef })
        if (saved?.intent.source.kind === 'prompt' && saved.intent.source.authorHuman === true) {
          const receipt = await this.inspectAgentInput({ key: inputRef })
          if (receipt) await this.publishInputReceipt(receipt)
          return
        }
      } catch (error) { this.publishInputConversationFailure(inputRef, error); return }
    }
    if (message.userContent) await this.recordMessageAfterSideEffect(session, `prompt:${operationId}`,
      title, message.userContent, now, 'user', { status, publicContent: 'confirmed', ...(declaredTrigger ? { declaredTrigger } : {}), ...(inputRef ? { inputRef } : {}),
        ...(message.authorProfile ? { authorProfile: publicAuthorProfile(message.authorProfile) } : {}),
        ...(message.inputImages === undefined ? {} : { inputImages: message.inputImages }),
        ...(message.inputContext ? { inputContext: message.inputContext, inputContextSource: message.inputContextSource, ...(message.inputContextCaptureProof ? { inputContextCaptureProof: message.inputContextCaptureProof } : {}) } : {}),
        ...(message.authorAgentSessionId ? { authorAgentSessionId: message.authorAgentSessionId } : {}),
        ...(message.authorHuman ? { authorHuman: true } : {}),
        ...(message.authorExternal ? { authorExternal: message.authorExternal } : {}),
        ...(message.sourceDevice ? { sourceDevice: message.sourceDevice } : {}),
        ...(message.sourceChannel ? { sourceChannel: message.sourceChannel } : {}) })
  }

  /** Append authenticated platform observation to the original history; never dispatch or wake a Run. */
  async recordExternalConversationMessage(value: AgentExternalConversationReference): Promise<AgentExternalConversationReceipt> {
    const input = parseExternalConversationReference(value)
    return await this.serializeInputConversationWrite(JSON.stringify(['external-record', input.agentSessionId]), () => this.recordExternalConversationMessageNow(input))
  }

  private async recordExternalConversationMessageNow(value: AgentExternalConversationReference): Promise<AgentExternalConversationReceipt> {
    const owner = this.externalConversationAuthority
    const input = parseExternalConversationReference(value)
    if (!owner) throw new AgentMuxError('The original external conversation owner is unavailable. Retain the original message; local input remains available.', 'EXTERNAL_RECORD_AUTHORITY_UNAVAILABLE')
    const observed = parseExternalConversationAuthority(await owner.resolveConversationMessage(input)), message = observed.message
    if (!message || message.agentSessionId !== input.agentSessionId || message.ingressId !== input.ingressId || !isDeepStrictEqual(message.authoritySource, input.authoritySource)) throw new AgentMuxError('The original external conversation target is unconfirmed.', 'EXTERNAL_RECORD_TARGET_UNCONFIRMED')
    const session = await this.currentStoredAgentSession(input.agentSessionId)
    if (message.hostId !== session.hostId) throw new AgentMuxError('The original message belongs to another Host.', 'EXTERNAL_RECORD_TARGET_UNCONFIRMED')
    const recordId = externalConversationRecordId(message.author), existing = await this.readCurrentCapturedRecord(input.agentSessionId, recordId)
    const receipt = (revision: string): AgentExternalConversationReceipt => ({ ...input, record: { hostId: session.hostId, agentSessionId: input.agentSessionId, source: { kind: 'captured', recordId } }, revision })
    if (existing) {
      if (existing.item.content !== message.body || !existing.item.authorExternal || !isDeepStrictEqual(externalConversationAuthor(existing.item.authorExternal), message.author)) throw new AgentMuxError('The original external message conflicts with retained content.', 'EXTERNAL_RECORD_CONFLICT')
      if (!message.inputMetadata || isDeepStrictEqual(existing.item.externalInput, message.inputMetadata)) return receipt(existing.revision)
      const now = Math.max(Date.now(), existing.item.updatedAt), commit = await this.store.applyTimelineMutation({ type: 'upsert', agentSessionId: input.agentSessionId,
        item: { ...existing.item, externalInput: message.inputMetadata, updatedAt: now } })
      if (commit.changed) this.publisher.publishTimeline(commit, { source: 'user', observedAt: now, run: session.run }, session.hostId)
      return receipt(commit.position.revision)
    }
    const current = parseExternalConversationAuthority(await owner.resolveConversationMessage(input))
    if (current.authority !== 'current' || !isDeepStrictEqual({ ...current.message, inputMetadata: undefined }, { ...message, inputMetadata: undefined })) throw new AgentMuxError('This original group relationship cannot admit a new conversation record. Its source and local Agent remain available.', current.code ?? 'EXTERNAL_RECORD_AUTHORITY_UNAVAILABLE')
    const now = Date.now(), mutation: AgentTimelineMutation = { type: 'append', agentSessionId: input.agentSessionId, item: {
      id: recordId, agentSessionId: input.agentSessionId, kind: 'user_message', source: 'user', status: 'complete', createdAt: now, updatedAt: now,
      title: 'Group message', content: message.body, publicContent: 'confirmed', authorExternal: message.author, sourceChannel: 'agent-message',
      ...(current.message?.inputMetadata ? { externalInput: current.message.inputMetadata } : {})
    } }
    const commit = await this.store.applyTimelineMutation(mutation)
    if (commit.changed) this.publisher.publishTimeline(commit, { source: 'user', observedAt: now, run: session.run }, session.hostId)
    return receipt(commit.position.revision)
  }

  /** Transport owner records an operation on its exact Session without duplicating Runtime state. */
  async recordDeviceOperation(agentSessionId: string, operationId: string, method: string,
    sourceDevice: import('./types.js').AgentOperationDevice, result: 'confirmed' | 'failed' | 'unknown'): Promise<void> {
    const session = this.requireAgentSession(agentSessionId)
    await this.recordMessageAfterSideEffect(session, `device-operation:${operationId}`, '设备操作',
      `${method} · ${result === 'confirmed' ? '已提交' : result === 'failed' ? '失败' : '结果未确认'}`,
      Date.now(), 'agentmux', { sourceDevice, ...(result === 'failed' ? { status: 'failed' as const } : {}) })
  }

  private async recordMessageAfterSideEffect(
    session: AgentMuxAgentSession,
    itemId: string,
    title: string,
    content: string,
    observedAt: number,
    source: 'user' | 'agentmux',
    delivery: { declaredTrigger?: AmuxTriggerKind; a2aNotificationId?: string; sourceDevice?: import('./types.js').AgentOperationDevice; sourceChannel?: import('./types.js').AgentMessageChannel; authorAgentSessionId?: string; authorHuman?: boolean; authorExternal?: import('./external-author.js').AgentExternalMessageAuthor; status?: 'complete' | 'failed'; publicContent?: 'confirmed'; inputRef?: AgentPromptInputKey;
      authorProfile?: import('./author-profile.js').AgentAuthorProfile; inputImages?: import('./agent-input-resource.js').AgentInputImage[]; inputContext?: import('./browser-input-context.js').BrowserInputContext; inputContextSource?: import('./browser-input-context.js').BrowserInputContextSource; inputContextCaptureProof?: AgentInputContextCaptureProof } = {}
  ): Promise<void> {
    const mutation: AgentTimelineMutation = {
      type: 'append',
      agentSessionId: session.agentSessionId,
      item: {
        id: itemId,
        agentSessionId: session.agentSessionId,
        kind: source === 'agentmux' ? 'system_message' : 'user_message',
        status: delivery.status ?? 'complete',
        source,
        createdAt: observedAt,
        updatedAt: observedAt,
        title,
        content,
        ...(source === 'agentmux' && delivery.a2aNotificationId ? { a2aNotificationId: delivery.a2aNotificationId } : {}),
        ...(source === 'user' && delivery.authorProfile ? { authorProfile: delivery.authorProfile } : {}),
        ...(source === 'user' && delivery.inputImages !== undefined ? { inputImages: delivery.inputImages } : {}),
        ...(source === 'user' && delivery.inputContext ? { inputContext: delivery.inputContext, ...(delivery.inputContextSource ? { inputContextSource: delivery.inputContextSource } : {}), ...(delivery.inputContextCaptureProof ? { inputContextCaptureProof: delivery.inputContextCaptureProof } : {}) } : {}),
        ...(source === 'user' && delivery.declaredTrigger ? { declaredTrigger: delivery.declaredTrigger } : {}),
        ...(source === 'user' && delivery.publicContent ? { publicContent: delivery.publicContent } : {}),
        ...((source === 'user' || delivery.a2aNotificationId !== undefined) && delivery.inputRef ? { inputRef: delivery.inputRef } : {}),
        ...(delivery.sourceDevice ? { sourceDevice: delivery.sourceDevice } : {}),
        ...(delivery.sourceChannel ? { sourceChannel: delivery.sourceChannel } : {}),
        ...(source === 'user' && delivery.authorExternal ? { authorExternal: delivery.authorExternal } : {}),
        ...(source === 'user' && delivery.authorAgentSessionId
          ? { authorAgentSessionId: delivery.authorAgentSessionId }
          : source === 'user' && delivery.authorAgentSessionId === undefined && delivery.authorHuman === true
            ? { authorHuman: true }
            : {})
      }
    }
    const evidence = { source, observedAt, run: { ...session.run } }
    try {
      await this.persistAndPublishTimeline(mutation, evidence, session.hostId)
    } catch (error) {
      this.publisher.publish({
        type: 'agent-error',
        agentSessionId: session.agentSessionId,
        code: error instanceof AgentMuxError ? error.code : 'AGENT_TIMELINE_PERSIST_FAILED',
        message: error instanceof Error ? error.message : String(error),
        evidence
      })
    }
  }

  /**
   * `post-launch-only` 的 Provider：启动期送不到的那份文本，在进程起来之后按一条普通 turn 键入。
   *
   * 为什么必须存在：这类 CLI 的交互 UI 没有「带着一条 prompt 启动并继续活着」的入口（出处见对应
   * Provider 模块），于是 `buildLaunch`/`buildResumeLaunch` 会当场拒绝任何启动期 prompt。若只到
   * 「不交给 buildLaunch」就收手，用户的原话就只落进时间轴、永不进入进程——正是 `promptDelivery`
   * 这条轴要消灭的那类静默丢失，只是换了个地方发生。所以两条生命周期路径都必须走到这里。
   *
   * 失败要说出来而不是吞掉：进程已经起来了，抛出去会让调用方以为整次启动失败（并触发它的回滚），
   * 但沉默会让界面看起来一切正常而投递结果未知。于是发 `agent-error`——Run 保留，用户被
   * 告知确认未完成，先检查 Agent 回复再决定是否重投。返回值让调用方按真实结果记录历史。
   */
  private postLaunchPromptConfirmed(record: import('./types.js').AgentPromptSubmissionRecord | null,
    text: string, message: AgentPromptMessageContent): boolean {
    const claim = record?.admission
    return Boolean(claim?.acknowledged && (claim.transport !== 'native' || claim.native.outcome === 'admitted') && claim.intent?.prompt === text &&
      isDeepStrictEqual(claim.intent.message, message))
  }

  /** Creation authority is local to this original input; it never gates ordinary Agent input. */
  private async assertCreationInputCurrent(original: AgentMuxStoredAgentSession, run: CtxmuxAdapterRun): Promise<void> {
    const refused = () => new AgentMuxError('The original creation input owner changed or its Run was stopped. No initial input was dispatched.',
      'AGENT_INITIAL_INPUT_SUPERSEDED', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
    if (original.creation?.createOperationId) await this.assertCreationNotCancelled(original.creation.createOperationId)
    const current = await this.store.readMetadata(original.agentSessionId), input = original.initialInput
    if (!current || current.creation?.resolution?.initialInputContinuation === 'held' || !input?.key || !sameRun(current.run, original.run) || current.run.runId !== run.runId ||
        current.hostId !== original.hostId || current.providerId !== original.providerId || current.executorId !== original.executorId ||
        current.workspacePath !== original.workspacePath || current.capabilityHash !== original.capabilityHash ||
        original.nativeActor && !isDeepStrictEqual(current.nativeActor, original.nativeActor) ||
        !isDeepStrictEqual(current.initialInput?.key, input.key) || current.initialInput?.digest !== input.digest ||
        !isDeepStrictEqual(current.initialInput?.message, input.message)) throw refused()
    assertAgentInputEpoch(current, input)
    const lifecycle = await this.store.readLifecycleReservation(current.agentSessionId)
    if (lifecycle?.kind === 'stop' && sameRun(lifecycle.expectedRun, current.run)) throw refused()
    const live = await this.kernel.status(run.runId)
    this.assertAgentRun(current, live)
    if (live.state.type !== 'running' || live.pid !== run.pid) throw refused()
    // Re-read after Runtime IO; a queued observer cannot outrun a durable resolve control.
    const latest = await this.store.readMetadata(original.agentSessionId)
    if (original.creation?.createOperationId) await this.assertCreationNotCancelled(original.creation.createOperationId)
    if (!latest || latest.creation?.resolution?.initialInputContinuation === 'held') throw refused()
    assertAgentInputEpoch(latest, input)
    assertAgentInputEpoch(optionalInputEpoch(await this.store.readInputEpoch()), input)
  }

  /** Continue only the original input owner. Native recovery decisions stay in the recovery service. */
  private async continueInitialInput(session: AgentMuxStoredAgentSession, run: CtxmuxAdapterRun,
    assertCurrent?: () => Promise<void>): Promise<AgentMuxStoredAgentSession> {
    let current = await this.registry.refresh(session.agentSessionId, session.run)
    const input = current.initialInput
    if (current.creation?.resolution?.initialInputContinuation === 'held' || !input?.key || !sameRun(current.run, session.run) ||
        input.key.expectedRun.runId !== run.runId || current.run.runId !== run.runId) return current
    if (input.delivery === 'launch') {
      if (input.state !== 'launch-carried' || input.receipt?.run.runId !== run.runId || input.receipt.operationId !== input.lifecycleOperationId) return current
      return await this.updateExactAgentSession(current.agentSessionId, current.run, saved => ({ ...saved,
        creation: { ...saved.creation!, initialPrompt: saved.creation!.initialPrompt === 'not-requested' ? 'not-requested' : 'confirmed',
          ...(input.message.systemContext ? { agentMuxContext: 'confirmed' as const } : {}) }, updatedAt: Math.max(Date.now(), saved.updatedAt + 1) }))
    }
    let record = await this.inspectAgentPromptSubmission(input.key)
    if (!record && input.state === 'prepared' && run.state.type === 'running') {
      // Read the fence only on the dispatch path. Existing receipts can still settle.
      if (current.creation?.createOperationId && await this.store.readCreationCancellation(current.creation.createOperationId)) return current
      const provider = this.providers.get(current.providerId)
      const actor = current.nativeActor
      if (actor && provider.managedAcp?.protocolId === actor.protocolId && !current.nativeHandle) return current
      let nativeSource: { providerId: string; nativeSessionId: string } | undefined
      if (current.nativeActor?.initializationControl) {
        // Opening this existing read-only observer does not create a claim. Failure,
        // unknown or a confirmed native object still awaiting persistence stays prepared.
        await this.ensureTerminalFrontendObservation(current)
        current = await this.registry.refresh(current.agentSessionId, current.run)
        const frontend = this.terminalFrontendWatches.get(current.agentSessionId)?.frontend
        const initialization = frontend?.initialization, handle = current.nativeHandle
        if (!frontend || !sameRun(frontend.run, current.run) || initialization?.phase !== 'ready' ||
            initialization.lifecycleOperationId !== input.lifecycleOperationId || initialization.native.state !== 'confirmed' ||
            handle?.kind !== 'provider' || handle.providerId !== current.providerId || handle.sessionId !== initialization.native.sessionId) return current
        nativeSource = { providerId: handle.providerId, nativeSessionId: handle.sessionId }
      }
      await this.deliverPostLaunchPrompt(provider, current, run, input.lifecycleOperationId,
        input.prompt, input.message, input.key.submissionId, nativeSource, async () => { await assertCurrent?.(); await this.assertCreationInputCurrent(session, run) }, input.inputEpoch)
      record = await this.inspectAgentPromptSubmission(input.key)
    }
    // Absence of a receipt is absence of knowledge, never a possibly-applied claim.
    if (!record) return current
    const matches = isDeepStrictEqual(record.admission?.inputKey, input.key) &&
      record.admission?.intent?.prompt === input.prompt && isDeepStrictEqual(record.admission.intent.message, input.message)
    const accepted = matches && this.postLaunchPromptConfirmed(record, input.prompt, input.message)
    const notApplied = matches && agentPromptNotApplied({ run: record.run, ...(record.admission ? { promptCompletionAdmission: record.admission } : {}),
      ...(record.terminalPromptSubmission ? { terminalPromptSubmission: record.terminalPromptSubmission } : {}) }) !== undefined
    const state = accepted ? record.admission?.transport === 'native' ? 'native-admitted' : 'terminal-confirmed' : notApplied ? 'not-applied' : 'unknown'
    const next = await this.updateExactAgentSession(current.agentSessionId, current.run, saved => {
      if (!isDeepStrictEqual(saved.initialInput?.key, input.key) || saved.initialInput?.digest !== input.digest) throw new AgentMuxError(
        'The original creation input changed before its receipt was saved.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      const creation = saved.creation && { ...saved.creation,
        initialPrompt: saved.creation.initialPrompt === 'not-requested' ? 'not-requested' as const : accepted ? 'confirmed' as const : 'unconfirmed' as const,
        ...(input.message.systemContext ? { agentMuxContext: accepted ? 'confirmed' as const : 'unconfirmed' as const } : {}) }
      if (saved.initialInput.state === state && isDeepStrictEqual(saved.creation, creation)) return saved
      return { ...saved, initialInput: { ...saved.initialInput, state }, ...(creation ? { creation } : {}), updatedAt: Math.max(Date.now(), saved.updatedAt + 1) }
    })
    this.publishSession(next)
    return next
  }

  private async deliverPostLaunchPrompt(
    provider: AgentProvider,
    session: AgentMuxAgentSession,
    run: CtxmuxAdapterRun,
    lifecycleOperationId: string,
    text: string,
    message: AgentPromptMessageContent,
    originalSubmissionId?: string,
    nativeSource?: { providerId: string; nativeSessionId: string },
    assertCurrent?: () => Promise<void>,
    inputEpoch?: string
  ): Promise<boolean> {
    if (!text.trim()) return true
    const originalKey = originalSubmissionId ? { kind: 'prompt' as const, agentSessionId: session.agentSessionId, expectedRun: session.run, submissionId: originalSubmissionId } : undefined
    try {
      if (originalKey) {
        const record = await this.inspectAgentPromptSubmission(originalKey)
        if (record) return this.postLaunchPromptConfirmed(record, text, message)
      }
      // Only carrier qualification and submission hold the ordered input lane.
      const startup = { kind: 'session-conversation', expectedRun: session.run, ...optionalInputEpoch(inputEpoch) } as const
      for (;;) {
        const renderObservation = new AbortController()
        try {
          await this.serializeAgentInput(session, async (current, live, diagnostic) => {
            const managedPlan = this.managedAcpPromptPlan(provider, current)
            await this.promptSubmission.submitInputPlan(
              current,
              live,
              originalSubmissionId ?? `launch-prompt:${lifecycleOperationId}`,
              text,
              managedPlan ?? provider.planPromptInput(text),
              originalKey ? { expectedRun: session.run, afterSubmissionId: null, ...optionalInputEpoch(inputEpoch) } : agentPromptCondition(session),
              undefined, undefined, false, renderObservation.signal, undefined, message,
              undefined, undefined, undefined, undefined, originalKey,
              {
                ...(originalKey ? { onlyIfUnclaimed: true } : {}),
                ...(nativeSource ? { requiredNativeSource: nativeSource } : {}),
                ...(assertCurrent ? { authority: { assertCurrent } } : {}),
                assertTerminalStartup: selected => {
                  if (this.nativeSessionStarting(selected, startup)) throw new TerminalStartupPending()
                }
              }, diagnostic
            )
          }, { kind: 'semantic', bytes: null, work: 'launch-prompt' }, { renderObservation })
          break
        } catch (error) {
          if (!(error instanceof TerminalStartupPending)) throw error
          const current = await this.registry.refresh(session.agentSessionId, session.run)
          const live = await this.requireCurrentAgentRun(current)
          const purpose = current.initialInput?.key?.expectedRun.runId === live.runId ? 'initial-input' : 'resumed-input'
          const waiting = await this.initialInputWait(current, live, startup, purpose, renderObservation.signal)
          if (waiting) {
            if ('failure' in waiting && waiting.failure) this.publishInputStartupFailure(current, waiting.failure)
            return false
          }
        }
      }
      return originalKey ? this.postLaunchPromptConfirmed(await this.inspectAgentPromptSubmission(originalKey), text, message) : true
    } catch (error) {
      if (originalKey) {
        try { if (this.postLaunchPromptConfirmed(await this.inspectAgentPromptSubmission(originalKey), text, message)) return true }
        catch { /* Keep the original unknown input and its observable failure below. */ }
      }
      // publish 本身若抛，异常会穿出这个方法，而调用点在 create/resume 的 try 内、且在内层 rollback
      // catch 之后——于是 Run 活着、hookBinding 已注册，调用方却收到「启动失败」。这个方法的合同是
      // **绝不抛**（进程已经起来了），所以兜到底。
      try {
        this.publisher.publish({
          type: 'agent-error',
          agentSessionId: session.agentSessionId,
          code: error instanceof AgentMuxError ? error.code : 'AGENT_LAUNCH_PROMPT_UNDELIVERED',
          message: `${provider.label} started, but delivery of its initial prompt was not confirmed. Check its response before submitting again.`,
          evidence: { source: 'user', observedAt: Date.now(), run: { ...session.run } }
        })
      } catch {
        // 连告知都发不出去时也不能把已经起来的 Run 拖成一次失败的启动。
      }
      return false
    }
  }

  private async updateExactAgentSession(
    agentSessionId: string,
    expectedRun: AgentMuxRunRef,
    update: (current: AgentMuxStoredAgentSession) => AgentMuxStoredAgentSession,
    futureIntentId?: string,
    author?: Readonly<AgentCapabilityBinding>,
    signal?: AbortSignal
  ): Promise<AgentMuxStoredAgentSession> {
    try {
      return await this.registry.update(agentSessionId, expectedRun, update, signal, futureIntentId, author)
    } catch (error) {
      if (!(error instanceof AgentMuxError) || error.code !== 'STALE_AGENT_SESSION') throw error
      const canonical = await this.registry.refresh(agentSessionId, expectedRun, undefined, signal)
      if (!sameRun(canonical.run, expectedRun)) {
        throw new AgentMuxError('Agent Session changed while semantic state was persisted.', 'STALE_AGENT_SESSION')
      }
      return await this.registry.update(agentSessionId, expectedRun, update, signal, futureIntentId, author)
    }
  }

  private publishNativeStatusFailure(session: AgentMuxStoredAgentSession | AgentMuxAgentSession, error: unknown): void {
    const current = this.registry.findByRun(session.run)
    if (this.reopensDisposed || current?.agentSessionId !== session.agentSessionId || current.providerId !== session.providerId ||
        !sameNativeHandle(current.nativeHandle, session.nativeHandle)) return
    this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
      code: error instanceof AgentMuxError ? error.code : 'AGENT_NATIVE_STATUS_UNAVAILABLE',
      message: `${error instanceof Error ? error.message : 'Native status observation is unavailable.'} The retained Session, Run and input remain available. Inspect the Session to retry observation.`,
      evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
    this.sessionObservationRetries.queue({ session: current, epoch: this.connectionEpoch }, 'native-status')
  }

  private async ensureTerminalFrontendObservation(session: AgentMuxStoredAgentSession | AgentMuxAgentSession): Promise<boolean> {
    if (this.reopensDisposed) return false
    const current = this.registry.findByRun(session.run), provider = this.providers.get(session.providerId)
    if (!current?.nativeActor?.frontendControl || !provider.observeTerminalFrontend) return true
    const key = JSON.stringify([session.run.runId, current.nativeActor])
    const existing = this.terminalFrontendWatches.get(session.agentSessionId)
    if (existing?.key === key && !existing.controller.signal.aborted) return await existing.pending
    existing?.controller.abort()
    const watch: TerminalFrontendWatch = {
      key, controller: new AbortController(), pending: Promise.resolve(false), failures: 0,
      ready: new Set()
    }
    this.terminalFrontendWatches.set(session.agentSessionId, watch)
    const live = (): boolean => {
      const latest = this.registry.findByRun(session.run)
      return !watch.controller.signal.aborted && this.terminalFrontendWatches.get(session.agentSessionId) === watch &&
        latest?.agentSessionId === session.agentSessionId && JSON.stringify([latest.run.runId, latest.nativeActor]) === key
    }
    watch.controller.signal.addEventListener('abort', () => {
      if (watch.retry) clearTimeout(watch.retry)
      watch.attempt?.abort(); watch.observer?.dispose()
    }, { once: true })
    const retry = (): void => {
      if (!live() || watch.retry) return
      const delay = Math.min(5000, 250 * 2 ** Math.min(watch.failures++, 5))
      watch.retry = setTimeout(() => {
        delete watch.retry
        if (!live()) { watch.controller.abort(); return }
        watch.pending = attempt()
      }, delay)
      watch.retry.unref?.()
    }
    const attempt = async (): Promise<boolean> => {
      watch.attempt?.abort(); watch.observer?.dispose(); delete watch.observer
      const controller = new AbortController(); watch.attempt = controller
      const active = (): boolean => live() && watch.attempt === controller && !controller.signal.aborted
      const unavailable = (message: string): void => {
        if (!active()) return
        watch.frontend = { run: { ...session.run }, frontendId: watch.frontend?.frontendId ?? current.nativeActor!.actorId,
          state: 'unknown', backendState: 'unknown', source: 'managed-process', observedAt: Date.now(), message }
        controller.abort(); watch.observer?.dispose(); delete watch.observer
        this.publishSession(current); this.recovery.wake(session.agentSessionId)
        retry()
      }
      const openingTimer = setTimeout(() => unavailable('The original frontend reader did not finish opening. The Session, Run and input remain available.'),
        TERMINAL_HANDSHAKE_TIMEOUT_MS)
      try {
        const run = await observePromptInput(controller.signal, () => this.requireCurrentAgentRun(current))
        if (!active()) return false
        if (run.state.type !== 'running' || !run.pid) { watch.controller.abort(); return false }
        // Dispose a late subscription too: cancellation never waits for a Provider reader.
        const opening = provider.observeTerminalFrontend!({ processId: run.pid, nativeActor: current.nativeActor!, workspacePath: current.workspacePath,
          signal: controller.signal, onUnavailable: unavailable, onFrontend: value => {
            if (!active()) return
            const observation = parseTerminalFrontendObservation(value)
            if (watch.frontend && watch.frontend.state !== 'unknown' && observation.observedAt < watch.frontend.observedAt) return
            watch.frontend = { ...observation, run: { ...session.run } }
            // Record only this accepted original observation, never status projection
            // or a new probe. Journal failure cannot change the live business state.
            this.startupDiagnostics.observe(this.registry.get(session.agentSessionId), observation)
            if (observation.state !== 'unknown') { watch.failures = 0; for (const ready of watch.ready) ready() }
            if (observation.state === 'detached') this.promptSubmission.cancelReadiness(session.agentSessionId)
            this.publishSession(current)
            // Every new exact fact can reawaken a paused original observation.
            this.recovery.observe(this.registry.get(session.agentSessionId), true)
            this.recovery.wake(session.agentSessionId)
          } })
        void opening.then(observer => { if (!active()) observer.dispose() }, () => {})
        const observer = await observePromptInput(controller.signal, () => opening)
        if (!active()) { observer.dispose(); return false }
        watch.observer = observer
        return true
      } catch (error) { unavailable(error instanceof Error ? error.message : String(error)); return false }
      finally { clearTimeout(openingTimer) }
    }
    watch.pending = attempt()
    return await watch.pending
  }

  private async observeInitialTerminalFrontend(session: AgentMuxStoredAgentSession): Promise<void> {
    // The one bounded handshake observation includes establishing the Provider reader.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new AgentMuxError(
      'The original frontend generation is still unconfirmed. Its Run and ordinary input remain available.',
      AGENT_TERMINAL_HANDSHAKE_TIMEOUT)), TERMINAL_HANDSHAKE_TIMEOUT_MS)
    let watch: TerminalFrontendWatch | undefined, ready!: () => void
    const abort = (): void => controller.abort(watch?.controller.signal.reason)
    try {
      await observePromptInput(controller.signal, () => this.ensureTerminalFrontendObservation(session))
      watch = this.terminalFrontendWatches.get(session.agentSessionId)
      if (!watch || watch.frontend?.state && watch.frontend.state !== 'unknown') return
      watch.controller.signal.addEventListener('abort', abort, { once: true })
      if (watch.controller.signal.aborted) abort()
      await observePromptInput(controller.signal, () => new Promise<void>(resolve => { ready = resolve; watch!.ready.add(ready) }))
    } finally {
      clearTimeout(timer)
      if (watch) { watch.controller.signal.removeEventListener('abort', abort); watch.ready.delete(ready) }
    }
  }

  /** One source-scoped metadata reader; its failure never changes input or Agent activity. */
  private async ensureNativeConfigurationObservation(requested: AgentMuxStoredAgentSession | AgentMuxAgentSession, retry = false): Promise<boolean> {
    const session = this.registry.findByRun(requested.run)
    if (session?.agentSessionId !== requested.agentSessionId || session.providerId !== requested.providerId ||
        !sameNativeHandle(session.nativeHandle, requested.nativeHandle)) return false
    const provider = this.providers.get(session.providerId), handle = session.nativeHandle
    if (!provider.observeConfiguration || handle?.kind !== 'provider') return true
    const target = { session, epoch: this.connectionEpoch }
    if (!this.currentSessionObservation(target) || !retry && this.sessionObservationRetries.has(target, 'native-configuration')) return false
    const key = sessionObservationSource(session)
    const existing = this.nativeConfigurationWatches.get(session.agentSessionId)
    if (existing?.key === key && !existing.controller.signal.aborted) return existing.starting ?? Boolean(existing.observer || existing.unsupported)
    existing?.controller.abort(); existing?.observer?.dispose()
    const watch: { key: string; runId: string; controller: AbortController; observer?: { dispose(): void }; starting?: Promise<boolean>; sequence?: number; unsupported?: true } = {
      key, runId: session.run.runId, controller: new AbortController()
    }
    this.nativeConfigurationWatches.set(session.agentSessionId, watch)
    const current = () => this.currentSessionObservation(target) && !watch.controller.signal.aborted && !watch.unsupported &&
      this.nativeConfigurationWatches.get(session.agentSessionId) === watch
    const unavailable = (code: string, message: string, source?: { sourceId: string; sequence: number }): void => {
      if (!current() || source && (!Number.isSafeInteger(source.sequence) || source.sequence <= (watch.sequence ?? 0))) return
      if (source) watch.sequence = source.sequence
      const owner = this.registry.findByRun(session.run)!
      const cached = this.nativeConfigurations.get(session.agentSessionId)
      if (cached && this.retainedNativeConfiguration(owner)) {
        const original = cached.snapshot.observation
        this.nativeConfigurations.set(session.agentSessionId, { ...cached, snapshot: { ...cached.snapshot,
          observation: { ...(original ?? { nativeSessionId: handle.sessionId, observedAt: cached.observedAt }),
            state: 'unconfirmed', issue: { code, message } } } })
      }
      this.publishSession(owner)
      if (code !== 'AGENT_CONFIGURATION_OBSERVATION_UNSUPPORTED') this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId, code,
        message: message + ' The original Session, Run, model choices and input are retained.',
        evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
      if (code === 'AGENT_CONFIGURATION_OBSERVATION_UNSUPPORTED') {
        // Frozen producer capabilities change with their source, not with a timer.
        watch.unsupported = true
        watch.observer?.dispose(); delete watch.observer
        this.sessionObservationRetries.settle(target, 'native-configuration')
      } else if (code !== 'AGENT_NATIVE_CONFIGURATION_GAP') {
        this.nativeConfigurationWatches.delete(session.agentSessionId)
        watch.controller.abort(); watch.observer?.dispose()
        this.sessionObservationRetries.queue(target, 'native-configuration')
      }
    }
    const starting = (async () => {
      try {
        const run = await this.requireCurrentAgentRun(session)
        if (!current()) return false
        if (run.state.type !== 'running' || run.pid === null) {
          this.nativeConfigurationWatches.delete(session.agentSessionId)
          watch.controller.abort()
          return false
        }
        const observer = await provider.observeConfiguration!({ processId: run.pid, workspacePath: session.workspacePath,
          ...(session.nativeActor ? { nativeActor: session.nativeActor } : {}), nativeHandle: handle,
          signal: watch.controller.signal,
          getConfiguration: () => current() ? structuredClone(this.retainedNativeConfiguration(this.registry.findByRun(session.run)!)) : null,
          onConfiguration: value => {
            if (!current()) return
            try {
              // A foreign thread notification is irrelevant to this original reader.
              const nativeSessionId = value?.observation?.nativeSessionId
              if (typeof nativeSessionId === 'string' && nativeSessionId !== handle.sessionId) return
              const snapshot = this.parseNativeConfiguration(session, value), observation = snapshot.observation!
              if (observation.state !== 'confirmed' || !observation.sourceId || observation.sequence === undefined)
                throw new AgentMuxError('The native configuration stream has no ordered observation.', 'CONTROL_PROTOCOL_ERROR')
              if (observation.sequence <= (watch.sequence ?? 0)) return
              watch.sequence = observation.sequence
              const before = this.retainedNativeConfiguration(this.registry.findByRun(session.run)!)
              this.sessionObservationRetries.settle(target, 'native-configuration')
              if (before?.revision === snapshot.revision && before.observation?.state === 'confirmed' &&
                  before.observation.sourceId === observation.sourceId && isDeepStrictEqual(before.options, snapshot.options)) return
              this.nativeConfigurations.set(session.agentSessionId, { run: session.run, nativeSessionId: handle.sessionId,
                actorId: session.nativeActor?.actorId, observedAt: observation.observedAt, snapshot })
              this.publishSession(this.registry.findByRun(session.run)!)
            } catch (error) { unavailable('AGENT_CONFIGURATION_OBSERVATION_INVALID',
              error instanceof Error ? error.message : 'The original configuration observation is unconfirmed.') }
          }, onUnavailable: unavailable }, handle.sessionId)
        if (!current() || watch.unsupported) { observer.dispose(); return Boolean(watch.unsupported) }
        watch.observer = observer
        return true
      } catch (error) {
        unavailable(error instanceof AgentMuxError ? error.code : 'AGENT_CONFIGURATION_OBSERVATION_UNAVAILABLE',
          error instanceof Error ? error.message : 'The original configuration observer is unavailable.')
        return Boolean(watch.unsupported)
      }
    })()
    watch.starting = starting
    try { return await starting } finally { delete watch.starting }
  }

  private async ensureNativeStatusObservation(requested: AgentMuxStoredAgentSession | AgentMuxAgentSession, retry = false): Promise<boolean> {
    const session = this.registry.findByRun(requested.run)
    if (session?.agentSessionId !== requested.agentSessionId || session.providerId !== requested.providerId ||
        !sameNativeHandle(session.nativeHandle, requested.nativeHandle)) return false
    const target = { session, epoch: this.connectionEpoch }
    if (!retry && this.sessionObservationRetries.has(target, 'native-status')) return false
    void this.ensureNativeConfigurationObservation(session)
    await this.ensureTerminalFrontendObservation(session)
    if (!this.currentSessionObservation(target)) return false
    const provider = this.providers.get(session.providerId)
    if (!provider.observeSessionStatus || !session.nativeHandle) return true
    const key = JSON.stringify([session.run.runId, session.nativeHandle])
    const existing = this.nativeStatusWatches.get(session.agentSessionId)
    if (existing?.key === key && !existing.controller.signal.aborted) { await existing.pending; return Boolean(existing.observer) }
    existing?.controller.abort(); existing?.observer?.dispose()
    const watch: {
      key: string; controller: AbortController; observer?: { dispose(): void }; pending: Promise<void>
      recordId?: string; sequence?: number; unconfirmed?: boolean; ingressRecordId?: string; ingressSequence?: number | undefined
    } = {
      key, controller: new AbortController(), pending: Promise.resolve(), unconfirmed: true
    }
    this.nativeStatusWatches.set(session.agentSessionId, watch)
    const currentWatch = () => this.currentSessionObservation(target) && !watch.controller.signal.aborted &&
      this.nativeStatusWatches.get(session.agentSessionId) === watch
    const trackSettlement = (): void => {
      const pending = watch.pending
      this.nativeStatusSettlements.add(pending)
      void pending.then(() => this.nativeStatusSettlements.delete(pending))
    }
    let unavailableObservation = false
    const unavailable = (code: string, message: string): void => {
      if (!currentWatch()) return
      unavailableObservation = true
      watch.unconfirmed = true
      this.publishSession(this.requireAgentSession(session.agentSessionId))
      this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId, code,
        message: `${message} The retained Session, Run and input remain available. Inspect the Session to retry observation.`,
        evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
      if (code !== 'AGENT_NATIVE_STATUS_GAP') {
        this.nativeStatusWatches.delete(session.agentSessionId)
        watch.controller.abort(); watch.observer?.dispose()
        this.sessionObservationRetries.queue(target, 'native-status')
      }
    }
    try {
      const unsettledSubagents = subagentScopeMatches(session.nativeSubagents, session)
        ? session.nativeSubagents.sessions.filter(child => child.phase === 'running').map(({ nativeAgentId, hookReceiptId, observedAt }) => ({ nativeAgentId, hookReceiptId, observedAt }))
        : undefined
      watch.observer = await provider.observeSessionStatus({ ...await this.providerNativeContext(session, await this.requireCurrentAgentRun(session)),
        nativeHandle: structuredClone(session.nativeHandle),
        signal: watch.controller.signal, onUnavailable: unavailable,
        ...(unsettledSubagents?.length ? { unsettledSubagents } : {}),
        onSubagentRecoveryUnavailable: message => {
          if (!currentWatch()) return
          this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId, code: 'AGENT_NATIVE_SUBAGENT_HISTORY_UNAVAILABLE',
            message: `${message} Retained child states remain available. Live observation and input continue.`,
            evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
        },
        onSubagentCompletion: completion => {
          watch.pending = watch.pending.then(async () => {
            if (!currentWatch()) return
            let applied = false
            const next = await this.updateExactAgentSession(session.agentSessionId, session.run, saved => {
              applied = false
              const roster = saved.nativeSubagents
              if (!currentWatch() || !sameNativeHandle(saved.nativeHandle, session.nativeHandle) ||
                !subagentScopeMatches(roster, saved) || roster.nativeSessionId !== completion.nativeSessionId ||
                !Number.isSafeInteger(completion.observedAt) || completion.observedAt <= 0) return saved
              const index = roster.sessions.findIndex(child => child.nativeAgentId === completion.nativeAgentId)
              const child = roster.sessions[index]
              // A retained completion may settle its known start. Native time is
              // kept so rereading the transcript cannot refresh or close a later start.
              if (!child || child.phase !== 'running' || completion.observedAt < child.observedAt ||
                  completion.startReceiptId !== undefined && completion.startReceiptId !== child.hookReceiptId) return saved
              const { waitingFor: _waiting, ...original } = child
              const children = roster.sessions.slice()
              children[index] = { ...original, phase: 'ended', state: 'done', outcome: 'completed', observedAt: completion.observedAt }
              applied = true
              return { ...saved, nativeSubagents: { ...roster, sessions: children }, updatedAt: Math.max(saved.updatedAt, completion.observedAt) }
            }, undefined, undefined, watch.controller.signal)
            if (applied && currentWatch()) this.publishSession(next)
          }).catch(error => unavailable(error instanceof AgentMuxError ? error.code : 'AGENT_NATIVE_SUBAGENT_STATUS_PERSIST_FAILED',
            error instanceof Error ? error.message : 'The native subagent completion could not be saved.'))
          trackSettlement()
        },
        onStatus: observation => {
          const latestSequence = watch.ingressSequence ?? watch.sequence
          if (currentWatch() && observation.recordId !== (watch.ingressRecordId ?? watch.recordId) &&
              (latestSequence === undefined || observation.sequence === undefined || observation.sequence > latestSequence)) {
            watch.unconfirmed = true
            watch.ingressRecordId = observation.recordId; watch.ingressSequence = observation.sequence
          }
          watch.pending = watch.pending.then(async () => {
            if (!currentWatch() ||
              observation.recordId === watch.recordId || (watch.sequence !== undefined && observation.sequence !== undefined && observation.sequence <= watch.sequence)) return
            const current = this.requireAgentSession(session.agentSessionId)
            if (!sameRun(current.run, session.run) || current.providerId !== session.providerId || !sameNativeHandle(current.nativeHandle, session.nativeHandle) || this.endedRuns.has(current.run.runId)) return
            const ended = observation.state === 'done' || observation.state === 'error' ||
              observation.state === 'unknown' && observation.endReason === 'interrupted'
            const hook = current.hookReceipt
            if (!ended && this.hookTurnPhases.get(session.run.runId) === 'in-turn' && hook?.nativeTurnId && hook.nativeTurnId !== observation.nativeTurnId &&
              (observation.nativeObservedAt === undefined || observation.nativeObservedAt <= hook.observedAt)) return
            if (observation.state === 'unknown' && !ended) {
              this.publishSession(current)
              watch.recordId = observation.recordId
              if (observation.sequence !== undefined) watch.sequence = observation.sequence
              this.publisher.publish({ type: 'agent-error', agentSessionId: current.agentSessionId,
                code: 'AGENT_NATIVE_STATUS_UNCONFIRMED',
                message: 'The native turn status is unknown. Retained work, child scopes, Session and input remain available.',
                evidence: { source: 'agentmux', run: { ...current.run }, observedAt: Date.now() } })
              return
            }
            let publishedState: AgentSemanticState = observation.state
            let displayAccepted = false, unattributedInitialSnapshot = false
            const next = await this.updateExactAgentSession(current.agentSessionId, current.run, saved => {
              displayAccepted = false; unattributedInitialSnapshot = false
              if (watch.controller.signal.aborted || saved.providerId !== session.providerId || !sameNativeHandle(saved.nativeHandle, session.nativeHandle)) return saved
              const resume = observation.initialSnapshot && [...Object.values(saved.continuityOperations ?? {}), saved.continuity].find(operation =>
                operation?.kind === 'resumed' && operation.agentSessionId === saved.agentSessionId && operation.newRun?.runId === saved.run.runId)
              if (resume) {
                const predecessor = saved.nativePromptPredecessor
                const exactPredecessor = predecessor?.run.runId === saved.run.runId && predecessor.previousRun.runId === saved.retiredRuns.at(-1)?.runId
                if (!exactPredecessor) {
                  // The Hook attributes the turn to this Run; only the Provider supplies its end.
                  // Bound retained ends by the resume, independently of when the Hook arrived.
                  const mainHook = currentNativeMainHook(saved)
                  const currentTurnEnded = (observation.state === 'done' || observation.state === 'error') &&
                    mainHook?.nativeTurnId === observation.nativeTurnId && observation.nativeObservedAt !== undefined &&
                    observation.nativeObservedAt >= resume.admittedAt && !nativeTargetSourceUnconfirmed(saved)
                  if (!currentTurnEnded) { unattributedInitialSnapshot = true; return saved }
                }
              }
              if (ended) {
                const previous = nativeTurnEndScopeMatches(saved) ? saved.nativeTurnEnds!.turns : {}
                const end = Object.hasOwn(previous, observation.nativeTurnId) ? previous[observation.nativeTurnId]! : {
                  recordId: observation.recordId, observedAt: Date.now(),
                  ...(observation.sequence === undefined || observation.sequence < 1 ? {} : { sequence: observation.sequence }),
                  ...(observation.endReason === undefined ? {} : { endReason: observation.endReason }),
                  ...(observation.nativeObservedAt === undefined ? {} : { nativeObservedAt: observation.nativeObservedAt }) }
                saved = { ...saved, nativeTurnEnds: { run: { ...saved.run }, providerId: saved.providerId,
                  nativeHandle: structuredClone(saved.nativeHandle!), turns: { ...previous, [observation.nativeTurnId]: end } } }
                const pending = saved.pendingInteraction
                const finishPermission = (request: AgentMuxInteractionRequest): AgentMuxInteractionRequest => {
                  const end = request.kind === 'permission' ? permissionNativeTurnEnd(saved, request) : undefined
                  return end && request.kind === 'permission' && request.permissionHook
                    ? { ...request, permissionHook: { ...request.permissionHook, nativeTurnEnded: { recordId: end.recordId, observedAt: end.observedAt } } }
                    : request
                }
                if (pending) saved = { ...saved, pendingInteraction: { ...pending, request: finishPermission(pending.request),
                  ...(pending.additionalRequests ? { additionalRequests: pending.additionalRequests.map(finishPermission) } : {}) } }
              }
              // A retained transcript can settle its original request without proving current activity.
              if (nativeTargetSourceUnconfirmed(saved)) return saved
              // Suppress a prior turn's current display, without discarding its exact historical end.
              const savedHook = saved.hookReceipt
              if (this.hookTurnPhases.get(session.run.runId) === 'in-turn' && savedHook?.nativeTurnId && savedHook.nativeTurnId !== observation.nativeTurnId &&
                (observation.nativeObservedAt === undefined || observation.nativeObservedAt <= savedHook.observedAt)) return saved
              const sameState = saved.semanticStatus?.nativeTurnId === observation.nativeTurnId &&
                saved.semanticStatus.state === observation.state &&
                JSON.stringify(saved.semanticStatus.failure) === JSON.stringify(observation.failure)
              if (sameState && (observation.state !== 'working' || observation.nativeObservedAt === undefined ||
                observation.nativeObservedAt <= saved.semanticStatus!.observedAt)) return saved
              if (observation.state === 'working' && saved.semanticStatus?.source === 'native-hook' &&
                (observation.nativeObservedAt === undefined || observation.nativeObservedAt <= saved.semanticStatus.observedAt)) return saved
              // Reading retained records never renews the native activity clock, including idle ends.
              if (observation.initialSnapshot && observation.state === 'working' && (observation.nativeObservedAt === undefined ||
                observation.nativeObservedAt <= (saved.semanticStatus?.observedAt ?? 0))) return saved
              publishedState = observation.state
              const revision = nextActivityEvidenceRevision(saved)
              const status = transitionAgentSemanticStatus(saved.semanticStatus, {
                state: publishedState === 'unknown' ? 'running' : publishedState,
                source: 'native-transcript', observedAt: observation.initialSnapshot || observation.state === 'working' ? observation.nativeObservedAt ?? 0 :
                  Math.max(Date.now(), (saved.semanticStatus?.observedAt ?? 0) + 1),
                nativeTurnId: observation.nativeTurnId,
                ...(observation.failure ? { failure: structuredClone(observation.failure),
                  detail: `[${observation.failure.code}] ${observation.failure.message}` } : {})
              }, revision)
              status.currentActivityRevision = revision
              if (observation.state === 'working' && observation.nativeObservedAt === undefined) delete status.stateEnteredAt
              displayAccepted = true
              return { ...saved, semanticStatus: status,
                ...(saved.recoveryActivity ? { recoveryActivity: { ...saved.recoveryActivity, evidenceRevision: saved.recoveryActivity.evidenceRevision ?? 1 } } : {}), updatedAt: Math.max(saved.updatedAt, status.observedAt),
                ...(acceptsAgentActivityState(saved.activityCommit, saved.run, status) ? {
                  activityCommit: advanceAgentActivityCommit(saved.activityCommit, {
                    id: JSON.stringify(['activity-state', 'native-transcript', saved.run.runId, observation.recordId]),
                    source: 'native-transcript', createdAt: status.observedAt,
                    activityState: { run: { ...saved.run }, state: status.state,
                      ...(status.stateEnteredAt === undefined ? {} : { stateEnteredAt: status.stateEnteredAt }) }
                  })
                } : {}) }
            })
            if (watch.controller.signal.aborted) return
            watch.recordId = observation.recordId
            if (observation.sequence !== undefined) watch.sequence = observation.sequence
            if (unattributedInitialSnapshot) {
              this.publishSession(next)
              this.publisher.publish({ type: 'agent-error', agentSessionId: next.agentSessionId, code: 'AGENT_NATIVE_STATUS_UNCONFIRMED',
                message: 'The retained initial snapshot cannot confirm a new turn for this restored Run. Existing live activity, history and input remain available.',
                evidence: { source: 'agentmux', run: { ...next.run }, observedAt: Date.now() } })
              return
            }
            // Preserve the original failure even when a newer turn owns current activity.
            // The captured record observes this source, not a claim that this Run caused it.
            if (observation.failure) {
              const observedAt = observation.nativeObservedAt ?? next.nativeTurnEnds?.turns[observation.nativeTurnId]?.observedAt ?? Date.now()
              await this.persistAndPublishTimeline({ type: 'upsert', agentSessionId: next.agentSessionId, item: {
                id: JSON.stringify(['native-failure', next.run.runId, observation.recordId]),
                agentSessionId: next.agentSessionId, kind: 'lifecycle', status: 'failed', source: 'native-transcript',
                createdAt: observedAt, updatedAt: observedAt, title: observation.failure.message,
                turnOutcome: { status: 'failed', failure: structuredClone(observation.failure) },
                ...(observation.nativeRecordId && next.nativeHandle?.kind === 'provider' ? { conversation: {
                  sameEvent: { hostId: next.hostId, agentSessionId: next.agentSessionId, source: { kind: 'native',
                    providerId: next.providerId, nativeSessionId: next.nativeHandle.sessionId, recordId: observation.nativeRecordId } }
                } } : {}),
                content: JSON.stringify(observation.failure)
              } }, { source: 'native-transcript', run: { ...next.run }, observedAt }, next.hostId)
            }
            if (!displayAccepted) {
              if (!nativeTargetSourceUnconfirmed(next) && next.semanticStatus?.source === 'native-transcript' &&
                  next.semanticStatus.state === observation.state && next.semanticStatus.nativeTurnId === observation.nativeTurnId && watch.ingressRecordId === observation.recordId) watch.unconfirmed = false
              this.publishSession(next); return
            }
            if (watch.ingressRecordId === observation.recordId) watch.unconfirmed = false
            if (next.activityCommit && !next.activityCommit.latestCommitted) await this.flushAgentActivity(next)
            if (watch.controller.signal.aborted || this.nativeStatusWatches.get(session.agentSessionId) !== watch) return
            if (observation.state === 'working' || ended)
              this.hookTurnPhases.set(session.run.runId, ended ? 'turn-ended' : 'in-turn')
            const status = next.semanticStatus!
            if (watch.controller.signal.aborted || this.nativeStatusWatches.get(session.agentSessionId) !== watch) return
            this.publishSession(next)
            this.publisher.publish({ type: 'agent-status', agentSessionId: next.agentSessionId,
              state: publishedState, ...(status.detail ? { detail: status.detail } : {}),
              ...(status.failure ? { failure: structuredClone(status.failure) } : {}),
              evidence: { source: 'native-transcript', run: { ...next.run }, observedAt: status.observedAt } })
          }).catch(error => unavailable(error instanceof AgentMuxError ? error.code : 'AGENT_NATIVE_STATUS_PERSIST_FAILED',
            error instanceof Error ? error.message : 'The native status could not be saved.'))
          trackSettlement()
        }
      })
      if (!this.currentSessionObservation(target) || watch.controller.signal.aborted || this.nativeStatusWatches.get(session.agentSessionId) !== watch) {
        watch.observer.dispose()
        return false
      }
      await watch.pending
    } catch (error) {
      unavailable(error instanceof AgentMuxError ? error.code : 'AGENT_NATIVE_STATUS_UNAVAILABLE', error instanceof Error ? error.message : 'Native status observation is unavailable.')
    }
    if (!unavailableObservation) this.sessionObservationRetries.settle(target, 'native-status')
    return !unavailableObservation
  }

  private async persistSemanticStatus(
    agentSessionId: string,
    expectedRun: AgentMuxRunRef,
    status: AgentStatus,
    signal?: AbortSignal
  ): Promise<AgentMuxStoredAgentSession> {
    const next = await this.updateExactAgentSession(agentSessionId, expectedRun, (current) => {
      if (
        current.semanticStatus &&
        current.semanticStatus.observedAt > status.observedAt
      ) return current
      const revision = nextActivityEvidenceRevision(current)
      const semanticStatus = { ...transitionAgentSemanticStatus(current.semanticStatus, status, revision), currentActivityRevision: revision }
      return {
        ...current,
        semanticStatus,
        ...(current.recoveryActivity ? { recoveryActivity: { ...current.recoveryActivity, evidenceRevision: current.recoveryActivity.evidenceRevision ?? 1 } } : {}),
        ...(acceptsAgentActivityState(current.activityCommit, expectedRun, semanticStatus) ? {
          activityCommit: advanceAgentActivityCommit(current.activityCommit, {
            id: JSON.stringify(['activity-state', status.source, expectedRun.runId, mintObjectId()]),
            source: status.source, createdAt: status.observedAt,
            activityState: { run: { ...expectedRun }, state: semanticStatus.state,
              ...(semanticStatus.stateEnteredAt === undefined ? {} : { stateEnteredAt: semanticStatus.stateEnteredAt }) }
          })
        } : {}),
        updatedAt: Math.max(current.updatedAt, status.observedAt)
      }
    }, undefined, undefined, signal)
    if (next.activityCommit?.latest.createdAt === status.observedAt && !next.activityCommit.latestCommitted) {
      await this.flushAgentActivity(next)
    }
    this.publishSession(next)
    return next
  }

  private async persistPendingInteraction(
    request: AgentMuxInteractionRequest,
    signal?: AbortSignal
  ): Promise<AgentMuxStoredAgentSession> {
    const expectedRun = request.evidence.run
    if (!expectedRun) {
      throw new AgentMuxError('Agent interaction omitted its exact Run.', 'INVALID_AGENT_INTERACTION')
    }
    return await this.updateExactAgentSession(request.agentSessionId, expectedRun, (current) => {
      const existing = current.pendingInteraction
      if (existing) {
        if (isDeepStrictEqual(agentInteractionRequestTarget(existing.request), agentInteractionRequestTarget(request))) return current
        if (existing.request.evidence.source !== 'acp' || request.evidence.source !== 'acp' ||
            this.acp.hasPendingInteraction(existing.request) || !this.acp.hasPendingInteraction(request)) {
          throw new AgentMuxError('Another Agent interaction is already pending.', 'AGENT_INTERACTION_BUSY')
        }
      }
      return {
        ...current,
        pendingInteraction: { request: structuredClone(request), ...(existing?.additionalRequests ? { additionalRequests: existing.additionalRequests } : {}) },
        updatedAt: Math.max(current.updatedAt, request.evidence.observedAt)
      }
    }, undefined, undefined, signal)
  }

  private async clearPendingInteraction(
    session: Pick<AgentMuxAgentSession, 'agentSessionId' | 'run'>,
    requestId: string,
    expectedRequest?: AgentMuxInteractionRequest
  ): Promise<AgentMuxStoredAgentSession> {
    return await this.updateExactAgentSession(session.agentSessionId, session.run, (current) => {
      if (!current.pendingInteraction) return current
      if (current.pendingInteraction.request.id !== requestId) {
        throw new AgentMuxError('Agent interaction changed before settlement.', 'UNKNOWN_AGENT_INTERACTION')
      }
      if (expectedRequest && !isDeepStrictEqual(agentInteractionRequestTarget(current.pendingInteraction.request), agentInteractionRequestTarget(expectedRequest))) {
        throw new AgentMuxError('The original interaction binding or request changed before settlement.', 'UNKNOWN_AGENT_INTERACTION')
      }
      const completion = current.pendingInteraction.nativeCompleted
      let next = { ...current, updatedAt: Date.now() }
      if (completion) for (const receipt of Object.values(current.interactionOperations ?? {})) {
        if (sameRun(receipt.run, current.run) && isDeepStrictEqual(agentInteractionRequestTarget(receipt.expectedRequest), agentInteractionRequestTarget(current.pendingInteraction.request))) {
          next = interactionReceiptPatch(next, receipt.operationId, { nativeCompleted: completion })
        }
      }
      const [request, ...additionalRequests] = current.pendingInteraction.additionalRequests ?? []
      if (request) next.pendingInteraction = { request, ...(additionalRequests.length ? { additionalRequests } : {}) }
      else delete next.pendingInteraction
      return next
    })
  }

  /** Reconcile only an already crossed original Input range; never create or replay an answer. */
  private async submitNativeInteractionResponse(
    session: AgentMuxAgentSession, run: CtxmuxAdapterRun, request: AgentMuxInteractionRequest,
    response: AgentMuxInteractionResponse, responseDigest: string, operationId: string, data: string
  ): Promise<void> {
    if (request.agentSessionId !== session.agentSessionId || request.evidence.source !== 'native-hook' ||
        request.evidence.run?.runId !== session.run.runId || run.runId !== session.run.runId) {
      throw new AgentMuxError('Native interaction receipt does not match the original Session and Run.', 'INVALID_AGENT_INTERACTION')
    }
    const bytes = Buffer.byteLength(data)
    const assertResponse = (state: NonNullable<AgentMuxAgentSession['pendingInteraction']>['response']): void => {
      if (!state || !bytes || state.responseDigest !== responseDigest || state.operationId !== operationId ||
          state.inputByteRange.endByte - state.inputByteRange.startByte !== bytes || !isDeepStrictEqual(state.value, response)) {
        throw new AgentMuxError('The original interaction response claim is missing or has different content.', 'AGENT_INTERACTION_RESPONSE_CONFLICT')
      }
    }
    let current = await this.updateExactAgentSession(session.agentSessionId, session.run, stored => {
      if (!stored.pendingInteraction || !isDeepStrictEqual(agentInteractionRequestTarget(stored.pendingInteraction.request), agentInteractionRequestTarget(request))) {
        throw new AgentMuxError('The original interaction request changed before receipt reconciliation.', 'UNKNOWN_AGENT_INTERACTION')
      }
      assertResponse(stored.pendingInteraction.response)
      return stored
    })
    const state = current.pendingInteraction!.response!
    // The shared cursor only makes this old operation safe to query; it never confirms this answer.
    if (run.acceptedInputBytes === null || run.acceptedInputBytes < state.inputByteRange.endByte) {
      throw new AgentMuxError('The original typed response receipt is unconfirmed. It will not be replayed; continue in the original terminal.', 'AGENT_INTERACTION_UNCONFIRMED')
    }
    let acceptedInputBytes = run.acceptedInputBytes
    if (!state.acknowledged) {
      const accepted = await this.kernel.input(session.run.runId, {
        ownerInstanceId: this.kernel.identity().daemonInstanceId, operationId: state.operationId,
        expectedByte: state.inputByteRange.startByte, data
      })
      if (accepted.run.runId !== session.run.runId || accepted.appliedByteRange.startByte !== state.inputByteRange.startByte ||
          accepted.appliedByteRange.endByte !== state.inputByteRange.endByte || accepted.run.acceptedInputBytes === null ||
          accepted.run.acceptedInputBytes < state.inputByteRange.endByte) {
        throw new AgentMuxError('CtxMux interaction receipt does not match the original Input claim.', 'AGENT_INTERACTION_RECEIPT_MISMATCH')
      }
      acceptedInputBytes = accepted.run.acceptedInputBytes
      current = await this.updateExactAgentSession(session.agentSessionId, session.run, stored => {
        stored = interactionReceiptPatch(stored, operationId, { delivery: 'bytes-accepted', inputByteRange: state.inputByteRange })
        if (stored.pendingInteraction?.request.id !== request.id) return stored
        assertResponse(stored.pendingInteraction.response)
        return { ...stored, pendingInteraction: { ...stored.pendingInteraction,
          response: { ...stored.pendingInteraction.response!, acknowledged: true } }, updatedAt: Date.now() }
      })
    }
    const settled = current.pendingInteraction?.request.id === request.id && agentInteractionResponseSettled(current.pendingInteraction)
      ? await this.clearPendingInteraction(current, request.id) : current
    this.publishSession(settled)
  }

  private cancelInputPreparationObservations(): void {
    this.inputPreparationLifetime.abort(new AgentMuxError(
      'The original Core input connection changed before dispatch; its Run remains available.', 'CTXMUX_DISCONNECTED'))
    this.inputPreparationLifetime = new AbortController()
  }

  private rawInputCall(context?: AgentRawInputCallContext): RawInputCall {
    const epoch = this.connectionEpoch
    const signal = context?.requestSignal ? AbortSignal.any([this.inputPreparationLifetime.signal, context.requestSignal]) : this.inputPreparationLifetime.signal
    return { signal, ...(context?.assertCurrent ? { author: context.assertCurrent.bind(context) } : {}), check: () => {
      signal.throwIfAborted()
      this.assertConnectionEpoch(epoch)
      this.requireConnected()
    } }
  }

  private async assertRawInputCurrent(call: RawInputCall): Promise<void> {
    call.check()
    if (call.author) await observePromptInput(call.signal, async () => { await call.author!() })
    call.check()
  }

  /** One physical Run channel has one capacity admission owner across raw APIs. */
  private async dispatchRawInput(runId: string, data: AgentMuxRunInputData, call: RawInputCall,
    diagnostic: InputPerformanceHandle, beforeDispatch: () => void, dispatched: () => void,
    channel?: CtxmuxAdapterInputChannel): Promise<{ appliedByteRange: { startByte: number; endByte: number } }> {
    const previous = this.rawInputAdmissions.get(runId) ?? Promise.resolve()
    let release!: () => void
    const ownAdmission = new Promise<void>(resolve => { release = resolve })
    // Cancelling this waiter may release its node, never its predecessor.
    const admitted = previous.then(() => ownAdmission)
    this.rawInputAdmissions.set(runId, admitted)
    void admitted.then(() => {
      if (this.rawInputAdmissions.get(runId) === admitted) this.rawInputAdmissions.delete(runId)
    })
    const releaseAdmission = () => { release() }
    try {
      await diagnostic.measure('input-order', () => observePromptInput(call.signal, () => previous))
      const owner = channel ?? await diagnostic.measure('current-run', () => observePromptInput(call.signal, () => this.kernel.openInput(runId)))
      await diagnostic.measure('input-capacity', () => owner.waitWritable(Buffer.byteLength(data), call.signal))
      await diagnostic.measure('input-authority', () => this.assertRawInputCurrent(call))
      beforeDispatch()
      diagnostic.executionOwner(this.kernel.identity().daemonInstanceId)
      call.check()
      const completion = owner.input(data)
      dispatched()
      // Never return the ACK through admission: Promise assimilation would
      // recreate the full-receipt queue this boundary replaces.
      releaseAdmission()
      return await diagnostic.measure('native-input', () => completion)
    } finally { releaseAdmission() }
  }

  private managedAcpPromptPlan(provider: AgentProvider, session: AgentMuxAgentSession): import('./types.js').AgentNativePromptInputPlan | undefined {
    const actor = this.registry.findByRun(session.run)?.nativeActor
    const managed = provider.managedAcp
    if (!actor || managed?.protocolId !== actor.protocolId) return undefined
    if (!managed.prepareInput || session.nativeHandle?.kind !== 'provider' || session.nativeHandle.providerId !== provider.id) throw new AgentMuxError(
      'The original ACP conversation has no confirmed prompt endpoint.', 'AGENT_NATIVE_INPUT_UNAVAILABLE',
      undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
    return { kind: 'native-rpc', operation: 'submit', protocolId: actor.protocolId, actorId: actor.actorId,
      threadId: session.nativeHandle.sessionId, sourceId: nativeInputSourceId({ providerId: provider.id, nativeSessionId: session.nativeHandle.sessionId }) }
  }

  private assertTerminalInputCarrier(session: AgentMuxAgentSession): void {
    const actor = this.registry.findByRun(session.run)?.nativeActor
    if (actor && this.providers.get(session.providerId).managedAcp?.protocolId === actor.protocolId) {
      throw new AgentMuxError('This original ACP Run has no terminal input channel. Its Session and protocol process are retained.',
        'AGENT_ACP_TERMINAL_INPUT_UNAVAILABLE', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
    }
  }

  private async writeAgentInput(
    requestedSession: AgentMuxAgentSession,
    data: AgentMuxRunInputData,
    source: AgentMuxAgentWriteInput['source'],
    inputKind: 'write' | 'paste' | 'posture',
    observation?: InputObservationReference | null,
    call: RawInputCall = this.rawInputCall(),
    retainedOperationId?: string
  ): Promise<AgentMuxRunInputAck> {
    this.assertTerminalInputCarrier(requestedSession)
    // 空载荷在这里就地收掉，不下到 ctxmux。daemon 的 RecoverableInput 校验会拒绝空载荷
    // （`recoverable native Input must not be empty`），而「按了键但没有字节要发」是**正常**的终端
    // 事件：IME 组字途中的 onData('')、旧式鼠标上报越界时的零长字节。把它当失败上报，等于用户在
    // TUI 里正常打字就吃到一个 unexpected error——Agent 好得很，是我们的传输层把一个无操作
    // 当成了故障（AGENTS.md 原则 11 的第 2 类，只是这一类连提醒都不需要：它不是降级，是无事发生）。
    //
    // 收在 Core 而不只是在某个 client：Core 是可独立发布的包，每个 client 都会撞上同一条校验。
    //
    // 走 serializeAgentInput 而不是在它外面直接返回：会话/Run 身份的校验（换了 Run、Run 已退出）
    // 只有一个事实源，空载荷不该自己再问一遍「run 还活着吗」——那会是第二份判定，且绕过串行闸。
    // 里面什么都不做：没有字节被接受，游标不推进，也不占一次 operationId。
    if (data.length === 0) {
      return await this.serializeAgentInput(requestedSession, async (session, run) => {
        await this.assertRawInputCurrent(call)
        const cursor = run.acceptedInputBytes
        return {
          runId: session.run.runId,
          appliedByteRange: cursor === null ? null : { startByte: cursor, endByte: cursor },
          acceptedThroughByte: cursor
        }
      }, {
        kind: source === 'terminal-protocol' ? 'protocol' : inputKind === 'paste' ? 'paste' : 'user', bytes: 0, parent: observation ?? null
      }, { rawInput: call })
    }
    // Capture at authorized preemption, before dispatch. Whole mouse controls may
    // change the target, so their ACK permits re-verification, never reuse of the old pane.
    // A late ACK cannot grant authority to an observer registered after that point.
    const mousePreparation = source === 'user' && inputKind === 'write' && isTerminalMouseReportPayload(data)
    let protocolObservers: AgentInputObservation[] = []
    const protocolInputs = new Set<AgentPromptProtocolInputBoundary>()
    let preempted = false, protocolSettled = false
    // This is the same operation later passed to ctxmux, before any input-lane or ACK fact exists.
    const operationId = retainedOperationId ?? mintObjectId()
    const preempt = () => {
      call.check()
      if (source === 'terminal-protocol' || mousePreparation) {
        protocolObservers = [...(this.agentInputLanes.get(requestedSession.agentSessionId)?.renderObservations ?? [])]
          .filter(observation => sameRun(observation.run, requestedSession.run) && observation.protocolInput &&
            (mousePreparation ? !observation.protocolInput.preclaim?.claimStarted : observation.protocolInput.trackTerminalReplies))
        for (const observation of protocolObservers) protocolInputs.add(observation.protocolInput!)
      }
      preempted = true
      for (const protocol of protocolInputs) protocol.pending = (protocol.pending ?? 0) + 1
      this.cancelPromptRenderObservation(requestedSession, source,
        rawInputCancellationDetail(requestedSession, data, operationId, inputKind), mousePreparation)
    }
    // Reserve byte order immediately, while the original author read may still
    // be pending. Only its current success may yield the earlier render reader.
    const preparation = call.author ? this.assertRawInputCurrent(call).then(preempt) : (preempt(), undefined)
    if (preparation) void preparation.catch(() => {}) // The queued owner below consumes its original failure.
    return await this.serializeAgentInput(requestedSession, async (session, run, diagnostic, dispatch) => {
      // If the semantic observer has not read its first Run yet, this exact
      // channel snapshot establishes the pre-write cursor, never the ACK's end.
      for (const protocol of protocolInputs) protocol.origin ??= { inputByte: run.acceptedInputBytes, processId: run.pid }
      // The native terminal remains usable while a typed request is pending. These bytes
      // are not a semantic answer and must not settle or approve that request.
      // Raw input uses the original connection's immutable Run qualification.
      // The writer assigns each range; another Client's input needs no cursor read here.
      if (source === 'user') {
        try { await diagnostic.measure('session-state', () => this.recovery.userInput(session.agentSessionId, session.run.runId)) }
        catch (error) { this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
          code: 'CONTINUITY_INPUT_UNCONFIRMED', message: `Automatic recovery input priority persistence is unconfirmed. Your terminal input remains available. ${error instanceof Error ? error.message : String(error)}`,
          evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } }) }
      }
      // A pending native-hook response has one durable uncertainty marker.
      // Earlier failed input may clear it while this input waits. Observe the
      // current request only after that original transaction has settled.
      if (dispatch && source === 'user' && this.requireAgentSession(session.agentSessionId).pendingInteraction?.request.evidence.source === 'native-hook') {
        await diagnostic.measure('input-completion-order', () => dispatch!.waitForEarlier())
        const current = this.requireAgentSession(session.agentSessionId)
        if (!sameRun(current.run, session.run)) throw new AgentMuxError('Agent Session changed before native Input dispatch.', 'STALE_AGENT_SESSION')
        session = current
        run = await diagnostic.measure('current-run', () => observePromptInput(call.signal, () => this.requireCurrentAgentRun(session)))
        dispatch = undefined
      }
      const pending = this.requireAgentSession(session.agentSessionId).pendingInteraction
      // Capture once before the side effect. A later ACK cannot modify a new request.
      const requestId = source === 'user' && !pending?.nativeInput && pending?.request.evidence.source === 'native-hook'
        ? pending.request.id : undefined
      const expectedByte = run.acceptedInputBytes
      if (!dispatch && expectedByte === null) {
        throw new AgentMuxError('CtxMux omitted its accepted Input byte cursor.', 'CTXMUX_INPUT_CURSOR_MISSING')
      }
      // Save uncertainty before the side effect; a crash must not re-enable an old typed approval.
      const observeNativeInput = async (delivery: 'unknown' | 'accepted' | 'not_applied'): Promise<void> => {
        if (!requestId) return
        try {
          const next = await this.updateExactAgentSession(session.agentSessionId, session.run, (current) => {
            const pending = current.pendingInteraction
            if (pending?.request.id !== requestId) return current
            const native = pending.nativeInput
            if (native && native.operationId !== operationId) return current
            if (delivery === 'not_applied') {
              if (!native) return current
              const { nativeInput: _removed, ...rest } = pending
              return { ...current, pendingInteraction: rest, updatedAt: Date.now() }
            }
            if (native?.delivery === delivery) return current
            return { ...current, pendingInteraction: {
              ...pending, nativeInput: { operationId, delivery, observedAt: native?.observedAt ?? Date.now() }
            }, updatedAt: Date.now() }
          })
          this.publishSession(next)
        } catch (error) {
          this.publisher.publish({ type: 'agent-error', code: 'AGENT_NATIVE_INPUT_PERSIST_FAILED',
            message: `Native input state could not be saved for Agent ${session.agentSessionId} (Run ${session.run.runId}). The terminal remains available; whether the saved request is still pending cannot be confirmed across restart. ${error instanceof Error ? error.message : String(error)}`,
            evidence: { source: 'user', observedAt: Date.now(), run: { ...session.run } } })
        }
      }
      await observeNativeInput('unknown')
      let result: { runId: string; pid: number | null; appliedByteRange: { startByte: number; endByte: number }; acceptedThroughByte: number | null }
      let dispatched = false
      try {
        if (dispatch) {
          const accepted = await this.dispatchRawInput(run.runId, data, call, diagnostic, () => {
            if (!sameRun(this.requireAgentSession(session.agentSessionId).run, session.run)) throw new AgentMuxError(
              'Agent Session changed before native Input dispatch.', 'STALE_AGENT_SESSION')
            this.assertAgentRun(session, run)
          }, () => { dispatched = true; dispatch!.releaseAdmission() }, dispatch.channel)
          result = { runId: run.runId, pid: run.pid, appliedByteRange: accepted.appliedByteRange,
            acceptedThroughByte: accepted.appliedByteRange.endByte }
        } else {
          await diagnostic.measure('input-authority', () => this.assertRawInputCurrent(call))
          if (!sameRun(this.requireAgentSession(session.agentSessionId).run, session.run)) throw new AgentMuxError(
            'Agent Session changed before native Input dispatch.', 'STALE_AGENT_SESSION')
          this.assertAgentRun(session, run)
          const ownerInstanceId = this.kernel.identity().daemonInstanceId
          diagnostic.executionOwner(ownerInstanceId)
          call.check()
          result = await diagnostic.measure('native-input', async () => {
            dispatched = true
            const accepted = await this.kernel.input(session.run.runId, { ownerInstanceId, operationId, expectedByte: expectedByte!, data })
            return { runId: accepted.run.runId, pid: accepted.run.pid, appliedByteRange: accepted.appliedByteRange,
              acceptedThroughByte: accepted.run.acceptedInputBytes }
          })
        }
      } catch (error) {
        if (!dispatched || error instanceof AgentMuxError && error.detail === 'not_applied') await observeNativeInput('not_applied')
        throw error
      }
      if (retainedOperationId && (result.runId !== session.run.runId || result.pid !== run.pid ||
        result.appliedByteRange.startByte !== expectedByte ||
        result.appliedByteRange.endByte - result.appliedByteRange.startByte !== Buffer.byteLength(data) ||
        result.acceptedThroughByte === null || result.acceptedThroughByte < result.appliedByteRange.endByte))
        throw new AgentMuxError('The original posture native byte acknowledgement belongs to another input.', 'CONTROL_PROTOCOL_ERROR')
      await observeNativeInput('accepted')
      if (dispatch && (protocolObservers.length > 0 || source === 'terminal-protocol')) {
        // Receipt arrival order need not be byte order. Preserve the original
        // continuity reader without making subsequent raw dispatch await it.
        await diagnostic.measure('input-completion-order', () => dispatch!.waitForEarlier())
      }
      for (const observation of protocolObservers) {
        const protocol = observation.protocolInput!
        const range = result.appliedByteRange
        const previous = protocol.acknowledged
        if (result.runId !== session.run.runId || result.pid !== run.pid ||
            range.endByte - range.startByte !== Buffer.byteLength(data) ||
            (!dispatch && range.startByte !== expectedByte) ||
            previous && (previous.processId !== run.pid ||
              (protocol.trackTerminalReplies ? previous.endByte !== range.startByte : previous.endByte > range.startByte))) {
          protocol.invalid = true
        } else {
          // The native writer's exact range can establish the first known
          // cursor when the earlier Run observation did not expose one.
          if (protocol.origin?.inputByte === null && protocol.origin.processId === run.pid) protocol.origin.inputByte = range.startByte
          protocol.acknowledged = { startByte: previous?.startByte ?? range.startByte,
            endByte: range.endByte, processId: run.pid }
        }
      }
      if (result.acceptedThroughByte === null) {
        throw new AgentMuxError('CtxMux omitted its accepted Input byte cursor.', 'CTXMUX_INPUT_CURSOR_MISSING')
      }
      for (const protocol of protocolInputs) protocol.pending = protocol.pending! - 1
      protocolSettled = true
      if (source === 'terminal-protocol' && result.runId === session.run.runId && result.pid === run.pid &&
          result.appliedByteRange.endByte - result.appliedByteRange.startByte === Buffer.byteLength(data)) {
        try { await this.recovery.protocolAccepted(session.agentSessionId, session.run.runId, operationId, result.appliedByteRange) }
        catch (error) { this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
          code: 'CONTINUITY_INPUT_UNCONFIRMED', message: `Terminal protocol input succeeded, but recovery input boundary persistence is unconfirmed. Ordinary input remains available. ${error instanceof Error ? error.message : String(error)}`,
          evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } }) }
      }
      // Raw bytes may edit a draft or control the terminal. Their ACK cannot revoke
      // a native task state. Semantic submission owns completion consumption;
      // Provider events own task transitions, independently of this input receipt.
      return {
        runId: session.run.runId,
        appliedByteRange: result.appliedByteRange,
        acceptedThroughByte: result.acceptedThroughByte
      }
    }, {
      kind: source === 'terminal-protocol' ? 'protocol' : inputKind === 'paste' ? 'paste' : mousePreparation ? 'mouse' : 'user', bytes: Buffer.byteLength(data), parent: observation ?? null
    }, { rawInput: call, rawPreparation: preparation, orderedRaw: inputKind !== 'posture' }).catch(error => {
      // A report can fail before dispatch (capacity, author or Run reads).
      // Such a yield has no confirmed ACK either.
      if (preempted) for (const protocol of protocolInputs) protocol.invalid = true
      throw error
    }).finally(() => {
      if (preempted && !protocolSettled) for (const protocol of protocolInputs) protocol.pending = protocol.pending! - 1
    })
  }

  private cancelPromptRenderObservation(session: AgentMuxAgentSession,
    source: AgentMuxAgentWriteInput['source'] | 'interaction-response',
    competingInput?: ReturnType<typeof rawInputCancellationDetail>, mousePreparation = false): void {
    const cancellation = new AgentMuxError(
      source === 'interaction-response' ? 'Input observation cancelled for a semantic interaction response.'
        : source === 'terminal-protocol' ? 'Input observation yielded for a terminal protocol response.'
          : 'Input observation cancelled for terminal user-source input.',
      'AGENT_INPUT_OBSERVATION_CANCELLED', JSON.stringify({ source: source === 'user' ? 'terminal-user' : source,
        ...(competingInput ? { competingInput } : {}) }))
    const lane = this.agentInputLanes.get(session.agentSessionId)
    for (const observation of lane?.renderObservations ?? []) {
      if (!sameRun(observation.run, session.run)) continue
      const preserveProtocolPreparation = source === 'terminal-protocol' ||
        mousePreparation && observation.protocolInput && !observation.protocolInput.preclaim?.claimStarted
      if (!preserveProtocolPreparation && observation.protocolInput) {
        observation.protocolInput.cancelled ??= cancellation
      }
      if (preserveProtocolPreparation && observation.protocolInput) {
        const preclaim = observation.protocolInput.preclaim
        if (!preclaim) continue // Initial qualification is outside the byte lane.
        if (!preclaim.claimStarted) {
          observation.controller.abort(preclaim.interruption)
          continue
        }
      }
      // Claimed render waits must release the lane for native query replies.
      observation.controller.abort(cancellation)
    }
  }

  private providerLaunch(session: AgentMuxAgentSession, run: CtxmuxAdapterRun): { command: string; args: readonly string[] } {
    // A retired Session still has an authoritative Run invocation. Only an exact
    // active binding may replace the managed wrapper with its original launch.
    const current = this.registry.findByRun(session.run)
    const actor = current?.agentSessionId === session.agentSessionId && sameRun(current.run, { runId: run.runId }) ? current.nativeActor : undefined
    const invocation = this.kernel.originalInvocation(run)
    return actor && actor.lifecycleOperationId === run.lifecycleOperationId ? actor.launch
      : { command: invocation.program ?? this.providers.get(session.providerId).executable, args: invocation.args }
  }

  private async providerNativeContext(session: AgentMuxAgentSession, run?: CtxmuxAdapterRun): Promise<AgentProviderPromptExecutionContext> {
    const stored = await this.store.readMetadata(session.agentSessionId)
    if (!stored || !sameRun(stored.run, session.run)) throw new AgentMuxError('Original initialization source changed.', 'STALE_AGENT_SESSION')
    if (run && !sameRun(session.run, { runId: run.runId })) throw new AgentMuxError('Original native observation names another Run.', 'STALE_AGENT_SESSION')
    let options: { commandOverride?: string; args?: readonly string[]; env?: Readonly<Record<string, string | undefined>> } | undefined
    // A complete original Start is stronger than logical launch overrides.
    // An explicit transcript locator already stands independently of an environment root.
    if (run?.lifecycleOperationId && stored.nativeHandle?.kind === 'provider' && !stored.nativeHandle.transcriptPath) {
      const operationId = run.lifecycleOperationId
      let retained: Awaited<ReturnType<CtxmuxRunAdapter['inspectRetainedStart']>> = null, runtimeId: string | undefined
      try {
        runtimeId = this.kernel.creationRuntimeIdentity().runtimeId
        retained = await this.kernel.inspectRetainedStart(operationId)
      } catch (error) {
        // A failed optional read does not withdraw an independently retained SDK source.
        // These typed errors already mean a returned witness failed its original validation.
        if (error instanceof AgentMuxError && ['PREPARED_START_RUNTIME_MISMATCH', 'INVALID_PREPARED_RUN'].includes(error.code)) throw error
      }
      if (retained) {
        if (retained.runtime.runtimeId !== runtimeId || this.kernel.creationRuntimeIdentity().runtimeId !== runtimeId ||
            retained.run.runId !== session.run.runId || retained.run.lifecycleOperationId !== operationId ||
            retained.run.workspacePath !== stored.workspacePath) throw new AgentMuxError(
          'The original retained native execution source is unconfirmed.', 'AGENT_CONTINUITY_EXECUTOR_UNCONFIRMED')
        assertPreparedAgentBinding(retained.prepared, stored, operationId, 'AGENT_CONTINUITY_EXECUTOR_UNCONFIRMED')
        options = { env: decodePreparedRun(retained.prepared).request.env }
      }
    }
    if (!options) {
      const retained = Object.values(stored.continuityOperations ?? {}).filter(operation => operation.kind === 'resumed' && operation.agentSessionId === stored.agentSessionId && operation.newRun?.runId === session.run.runId)
      const pointer = stored.continuity?.kind === 'resumed' && stored.continuity.newRun?.runId === session.run.runId ? stored.continuity : undefined
      if (pointer && !retained.some(operation => operation.operationId === pointer.operationId)) retained.push(pointer)
      if (retained.length > 1) throw new AgentMuxError('Original native execution source is ambiguous.', 'AGENT_CONTINUITY_EXECUTOR_UNCONFIRMED')
      const resumed = retained[0]
      const executor = resumed && readContinuityExecutor(stored.continuityExecutors, resumed.intentOperationId ?? resumed.operationId)
      if (executor && (executor.providerId !== stored.providerId || executor.executorId !== stored.executorId)) throw new AgentMuxError('Original native executor identity changed.', 'AGENT_CONTINUITY_EXECUTOR_UNCONFIRMED')
      if (executor?.source === 'sdk') options = executor.options
      else if (!resumed || executor?.source === 'creation') {
        // Current same-named configuration cannot stand in for an original source.
        if (stored.creation?.executorRevision) {
          const original = await this.hostExecutorOwner?.resolve(stored.executorId)
          if (!original || original.descriptor.configRevision !== stored.creation.executorRevision || original.config.providerId !== stored.providerId) throw new AgentMuxError(
            'Original creation environment is unconfirmed.', 'AGENT_CONTINUITY_EXECUTOR_UNCONFIRMED')
          options = { ...(original.config.command === undefined ? {} : { commandOverride: original.config.command }), args: original.config.args, env: original.config.env }
        } else if (stored.creation?.executorInvocationDigest) {
          options = await this.sessionExecutorOptions<AgentSessionHistoryPageOptions>(stored, {}, stored.agentSessionId)
        }
      }
    }
    const launch = run ? this.providerLaunch(session, run) : { ...(options?.commandOverride ? { command: options.commandOverride } : {}), args: options?.args ?? [] }
    return { ...launch, ...(options?.env ? { env: options.env } : {}), workspacePath: session.workspacePath,
      ...(run && session.hostId === 'local' && run.pid !== null ? { processId: run.pid } : {}),
      ...(session.nativeHandle ? { nativeHandle: session.nativeHandle } : {}),
      ...(session.nativePromptPredecessor?.run.runId === session.run.runId &&
        session.retiredRuns.at(-1)?.runId === session.nativePromptPredecessor.previousRun.runId
        ? { nativePromptPredecessor: session.nativePromptPredecessor } : {}) }
  }

  /** Read-only qualification shares cancellation with input observers, but never occupies the byte lane. */
  private async observeAgentInputPreparation<T>(session: AgentMuxAgentSession, timeoutMs: number,
    read: (signal: AbortSignal) => Promise<T>, requestedSignal?: AbortSignal,
    protocolInput?: AgentPromptProtocolInputBoundary,
    retainUntilQueued?: (release: (next?: AbortController) => void) => void): Promise<T> {
    const lane: AgentInputLane = this.agentInputLanes.get(session.agentSessionId) ?? {
      admission: Promise.resolve(), pending: new Set(), renderObservations: new Set<AgentInputObservation>() }
    const controller = new AbortController()
    const cancelRequested = () => controller.abort(requestedSignal?.reason)
    if (requestedSignal?.aborted) cancelRequested()
    else requestedSignal?.addEventListener('abort', cancelRequested, { once: true })
    const observation = { run: session.run, controller, ...(protocolInput ? { protocolInput } : {}) }
    lane.renderObservations.add(observation)
    this.agentInputLanes.set(session.agentSessionId, lane)
    const timeout = setTimeout(() => controller.abort(new AgentMuxError('Native input preparation timed out; the terminal remains available.', 'AGENT_INPUT_PREPARATION_UNCONFIRMED')), timeoutMs)
    let abort!: () => void
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(controller.signal.reason ?? new AgentMuxError('Native input preparation was cancelled.', 'AGENT_INPUT_PREPARATION_UNCONFIRMED'))
      controller.signal.addEventListener('abort', abort, { once: true })
      if (controller.signal.aborted) abort()
    })
    const release = (next?: AbortController) => {
      if (next && controller.signal.aborted) next.abort(controller.signal.reason)
      lane.renderObservations.delete(observation)
      this.releaseAgentInputLane(session.agentSessionId, lane)
    }
    let retained = false
    try {
      const value = await Promise.race([read(controller.signal), cancelled])
      if (retainUntilQueued) { retainUntilQueued(release); retained = true }
      return value
    } finally {
      clearTimeout(timeout)
      controller.signal.removeEventListener('abort', abort)
      requestedSignal?.removeEventListener('abort', cancelRequested)
      if (!retained) release()
    }
  }

  private async serializeAgentInput<T>(
    requestedSession: AgentMuxAgentSession,
    operation: (session: AgentMuxAgentSession, run: CtxmuxAdapterRun, diagnostic: InputPerformanceHandle, dispatch?: AgentRawInputDispatch) => Promise<T>,
    diagnosticInput: ({ kind: 'semantic'; bytes: null; work: InputPerformanceWork } | { kind: 'user' | 'mouse' | 'protocol' | 'paste'; bytes: number }) & { parent?: InputObservationReference | null },
    options: {
      renderObservation?: AbortController | undefined; protocolInput?: AgentPromptProtocolInputBoundary | undefined
      onQueued?: ((next?: AbortController) => void) | undefined
      retainPreclaimYield?: ((release: (next?: AbortController) => void) => void) | undefined
      preclaimDeadline?: number | undefined; preclaimSignal?: AbortSignal | undefined
      rawInput?: RawInputCall; rawPreparation?: Promise<void> | undefined; orderedRaw?: boolean
    } = {}
  ): Promise<T> {
    const { renderObservation, protocolInput, onQueued, retainPreclaimYield, preclaimDeadline, preclaimSignal, rawInput, rawPreparation, orderedRaw } = options
    const agentSessionId = requestedSession.agentSessionId
    const lifetime = this.inputPreparationLifetime.signal
    // A preclaim cancellation owns its read-only preparation. Ordinary raw
    // preemption only yields optional rendering and must retain typed dispatch.
    const preparationSignal = protocolInput?.preclaim && !protocolInput.preclaim.claimStarted && renderObservation
      ? AbortSignal.any([lifetime, renderObservation.signal, ...(preclaimSignal ? [preclaimSignal] : [])]) : lifetime
    const lane: AgentInputLane = this.agentInputLanes.get(agentSessionId) ?? {
      admission: Promise.resolve(),
      pending: new Set(),
      renderObservations: new Set<AgentInputObservation>()
    }
    const observation = renderObservation ? {
      run: { ...requestedSession.run }, controller: renderObservation,
      ...(protocolInput ? { protocolInput } : {})
    } : undefined
    // Register before queueing: raw input can arrive while this prompt awaits its predecessor.
    if (observation) lane.renderObservations.add(observation)
    // Transfer the original ACK observation synchronously, without an unobserved gap.
    onQueued?.(renderObservation)
    const diagnostic = this.inputPerformance.begin({ sessionId: agentSessionId, runId: requestedSession.run.runId,
      kind: diagnosticInput.kind, bytes: diagnosticInput.bytes, parent: diagnosticInput.parent ?? null,
      work: diagnosticInput.kind === 'semantic' ? diagnosticInput.work : null, blockedBy: lane.running?.reference() ?? null })
    try { const identity = this.runtimeIdentity(); diagnostic.executionOwner(identity.instanceId, identity.hostId) } catch { /* Observation cannot gate input. */ }
    const previous = orderedRaw ? lane.admission : Promise.all(lane.pending)
    // Only actual unfinished operations retain completion ownership. Ordinary
    // input never builds a historical Promise chain behind a missing ACK.
    const waitForEarlier = async (): Promise<void> => {
      const predecessors: Promise<void>[] = []
      for (const pending of lane.pending) {
        if (pending === completion) break
        predecessors.push(pending)
      }
      await Promise.all(predecessors)
    }
    let admit!: () => void
    const admitted = new Promise<void>(resolve => { admit = resolve })
    const releaseAdmission = () => {
      if (lane.running === diagnostic) delete lane.running
      admit()
    }
    beginPromptPreparationPhase(protocolInput, 'input-lane')
    let result!: T
    const predecessor = previous.catch(() => {})
    const queued = (preparationSignal === lifetime ? predecessor : observePromptInput(preparationSignal, () => predecessor)).then(async () => {
      lane.running = diagnostic
      diagnostic.dequeue()
      if (rawPreparation) await rawPreparation
      lifetime.throwIfAborted()
      rawInput?.check()
      const session = this.requireAgentSession(agentSessionId)
      if (!sameRun(session.run, requestedSession.run)) {
        throw new AgentMuxError('Agent Session changed before Input was accepted.', 'STALE_AGENT_SESSION')
      }
      // Preserve the original cancellation across a protocol yield, before a
      // later transport read can replace it with an unrelated connection error.
      if (protocolInput?.cancelled && protocolInput.preclaim && !protocolInput.preclaim.claimStarted &&
          renderObservation?.signal.aborted) throw promptPreparationFailure(protocolInput.cancelled)
      completePromptPreparationPhase(protocolInput)
      beginPromptPreparationPhase(protocolInput, 'current-run')
      const channel = orderedRaw ? await diagnostic.measure('current-run', () =>
        observePromptInput(rawInput!.signal, () => this.kernel.openInput(session.run.runId))) : undefined
      const run = channel ? channel.run : await diagnostic.measure('current-run', () => rawInput
        ? observePromptInput(rawInput.signal, () => this.requireCurrentAgentRun(session))
        : observePromptInput(preparationSignal, () => this.requireCurrentAgentRun(session)))
      if (channel) this.assertAgentRun(session, run)
      if (protocolInput?.preclaim && !protocolInput.preclaim.claimStarted && protocolInput.trackTerminalReplies) {
        protocolInput.origin ??= { inputByte: run.acceptedInputBytes, processId: run.pid }
      }
      preparationSignal.throwIfAborted()
      rawInput?.check()
      if (protocolInput?.preclaim && !protocolInput.preclaim.claimStarted) {
        const { acknowledged, origin, invalid, pending, trackTerminalReplies } = protocolInput
        const cursor = run.acceptedInputBytes
        // Prepared transports need continuous evidence through their frozen cursor.
        // A manual Send checks its own mouse receipts and starts at the live cursor.
        const rangeMismatch = acknowledged !== undefined &&
          (acknowledged.processId !== run.pid || origin?.processId !== run.pid ||
            origin.inputByte === null ||
            acknowledged.endByte > origin.inputByte && acknowledged.startByte > origin.inputByte ||
            cursor === null || (trackTerminalReplies
              ? Math.max(origin.inputByte, acknowledged.endByte) !== cursor : acknowledged.endByte > cursor))
        if (invalid || pending || rangeMismatch) throw new AgentMuxError(
          'The original preparation protocol input receipt is unconfirmed; the original input and terminal are kept.',
          'AGENT_PROMPT_INPUT_UNCONFIRMED',
          JSON.stringify({ stage: 'preparation-receipt', invalid, pending: pending ?? 0, rangeMismatch, trackTerminalReplies,
            originByte: origin?.inputByte ?? null, confirmedThroughByte: acknowledged?.endByte ?? null, currentRunByte: cursor }))
      }
      completePromptPreparationPhase(protocolInput)
      if (run.state.type !== 'running') {
        throw new AgentMuxError(
          'Agent Run exited before Input could be accepted.',
          'STALE_AGENT_SESSION'
        )
      }
      diagnostic.stage('operation')
      result = await diagnostic.measure('operation', () => operation(session, run, diagnostic,
        channel ? { channel, waitForEarlier, releaseAdmission } : undefined))
    }).then(() => { diagnostic.settle(true) }, error => { diagnostic.settle(false); throw error }).finally(() => {
      releaseAdmission()
    })
    const completion = queued.catch(() => {})
    lane.pending.add(completion)
    lane.admission = orderedRaw ? admitted : completion
    this.agentInputLanes.set(agentSessionId, lane)
    void completion.then(() => {
      lane.pending.delete(completion)
      this.releaseAgentInputLane(agentSessionId, lane)
    })
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    const preclaimExpiry = preclaimDeadline === undefined ? undefined : new Promise<never>((_resolve, reject) => {
      deadlineTimer = setTimeout(() => {
        const preclaim = protocolInput?.preclaim
        // Once claim starts, only its durable input receipt can describe the outcome.
        if (!preclaim || preclaim.claimStarted) return
        const pane = preclaim.observation?.pane
        if (protocolInput?.invalid || pane?.evidenceGeneration !== this.screenEvidence.generation(agentSessionId)) delete preclaim.wait
        if (preclaim.wait) {
          try {
            const current = this.requireAgentSession(agentSessionId)
            if (current.run.runId !== preclaim.wait.runId || !this.screenEvidence.currentCompleteFrame(current)) delete preclaim.wait
          }
          catch { delete preclaim.wait }
        }
        const error = new AgentMuxError('Original input preparation timed out; the terminal remains available.', 'AGENT_INPUT_PREPARATION_UNCONFIRMED', promptPreparationObservationDetail(protocolInput))
        protocolInput!.cancelled ??= error
        renderObservation?.abort(protocolInput!.cancelled)
        reject(promptPreparationFailure(protocolInput!.cancelled))
      }, Math.max(1, preclaimDeadline - Date.now()))
    })
    try {
      await (preclaimExpiry ? Promise.race([queued, preclaimExpiry]) : queued)
      return result
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer)
      const preclaim = protocolInput?.preclaim
      const retained = observation && retainPreclaimYield && preclaim && !preclaim.claimStarted &&
        renderObservation?.signal.reason === preclaim.interruption
      if (retained) {
        retainPreclaimYield(next => {
          if (next && protocolInput?.cancelled) next.abort(protocolInput.cancelled)
          lane.renderObservations.delete(observation)
          this.releaseAgentInputLane(agentSessionId, lane)
        })
      } else if (observation) lane.renderObservations.delete(observation)
      // A public observation deadline cannot retire an unfinished transaction.
      this.releaseAgentInputLane(agentSessionId, lane)
    }
  }

  private releaseAgentInputLane(agentSessionId: string, lane: AgentInputLane): void {
    if (this.agentInputLanes.get(agentSessionId) === lane && lane.pending.size === 0 && lane.renderObservations.size === 0) {
      this.agentInputLanes.delete(agentSessionId)
    }
  }

  private requireAgentSession(agentSessionId: string): AgentMuxStoredAgentSession {
    return this.registry.get(agentSessionId)
  }

  private async resolveRawAgentSession(agentSessionId: string): Promise<AgentMuxStoredAgentSession> {
    const epoch = this.connectionEpoch
    return await this.registry.resolveMetadata(agentSessionId, 'local', () => {
      this.assertConnectionEpoch(epoch)
      this.requireConnected()
    })
  }

  /** A cancelled Hook must finish draining even if its read-only Runtime query never replies. */
  private async observeHookRun(runId: string, signal: AbortSignal): Promise<CtxmuxAdapterRun> {
    signal.throwIfAborted()
    let abort!: () => void
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    try {
      // Only the observation is abandoned. No input, lifecycle command, or shared connection is cancelled.
      return await Promise.race([this.kernel.status(runId), cancelled])
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  /** Only this Run's first or mismatching native subject requires a bounded process observation. */
  private async hookNativeWitness(session: AgentMuxStoredAgentSession, envelope: NativeHookEnvelope, signal: AbortSignal): Promise<{ handle?: AgentNativeSessionHandle; childSessionIds?: readonly string[]; candidates?: readonly Extract<AgentNativeSessionHandle, { kind: 'provider' }>[]; reason?: string }> {
    const provider = this.providers.get(session.providerId)
    const payload = envelope.payload ?? {}
    const eventName = resolveHookEventName(envelope.eventName, payload, provider.hook.eventNameSource) ?? 'unknown'
    const transition = provider.hook.nativeSessionTransition?.(eventName, payload) === true &&
      !nativeHookHasSubagentSubject(provider.hook, eventName, payload)
    if (!provider.hook.processNativeIdentity && !transition) return {}
    if (transition) this.hookNativeWitnesses.delete(session.run.runId)
    const incoming = (provider.hook.nativeHandle?.sessionIdKeys ?? []).map(key => normalizeNativeSessionId(payload[key])).find(Boolean)
    const candidate = JSON.stringify(incoming ?? null)
    const childCandidate = (provider.hook.subagentTracking?.idKeys ?? []).map(key => normalizeNativeSessionId(payload[key])).find(Boolean)
    const previous = this.hookNativeWitnesses.get(session.run.runId)
    if (previous && !hasSelectedNativeTarget(session) && (previous.candidate === candidate || previous.handle?.sessionId === incoming) &&
      (!childCandidate || previous.reason === 'native-witness-unavailable' || previous.childSessionIds?.includes(childCandidate) || previous.reason === `native-child-unconfirmed:${childCandidate}`)) return previous
    let result: { candidate: string; handle?: AgentNativeSessionHandle; childSessionIds?: readonly string[]; candidates?: readonly Extract<AgentNativeSessionHandle, { kind: 'provider' }>[]; reason?: string } = { candidate }
    try {
      const before = await this.observeHookRun(session.run.runId, signal)
      this.assertAgentRun(session, before)
      if (before.state.type !== 'running' || !before.pid || !provider.discoverNativeSession) throw new Error('Native process witness unavailable.')
      const discovery = await provider.discoverNativeSession({ processId: before.pid, nativeHandle: session.nativeHandle, command: this.providerLaunch(session, before).command, args: this.providerLaunch(session, before).args,
        env: {}, workspacePath: session.workspacePath, signal })
      const selected = hasSelectedNativeTarget(session)
      const members = discovery?.candidates ?? (selected && discovery?.handle && discovery.assertPresent ? [discovery] : undefined)
      if (members) {
        result.candidates = members.map(member => ({ ...member.handle }))
      }
      const witness = resolveNativeSessionWitness(discovery, selected ? session.nativeHandle : undefined)
      if (witness) await witness.assertValid()
      const after = await this.observeHookRun(session.run.runId, signal)
      this.assertAgentRun(session, after)
      if (after.state.type !== 'running' || after.pid !== before.pid) throw new Error('Native process changed during observation.')
      if (!witness || witness.handle.providerId !== session.providerId) {
        result.reason = members ? 'native-main-ambiguous' : 'native-witness-unavailable'
      } else result = { ...result, handle: { ...witness.handle },
        ...(witness.childSessionIds !== undefined ? { childSessionIds: witness.childSessionIds } : {}),
        ...(childCandidate && !witness.childSessionIds?.includes(childCandidate) ? { reason: `native-child-unconfirmed:${childCandidate}` } : {}) }
    } catch (error) {
      signal.throwIfAborted()
      delete result.candidates
      result.reason = error instanceof AgentMuxError && error.code === 'AGENT_NATIVE_IDENTITY_AMBIGUOUS'
        ? 'native-main-ambiguous' : 'native-witness-unavailable'
    }
    // Unavailable observation is not reusable source authority. The next relevant
    // Hook rechecks this same Run; it never authenticates an earlier lost event.
    if (result.candidates || result.reason === 'native-witness-unavailable' || result.reason === 'native-main-ambiguous') {
      this.hookNativeWitnesses.delete(session.run.runId)
    } else this.hookNativeWitnesses.set(session.run.runId, result)
    return result
  }

  /** The ordered native activity this Run last accepted, live or durably retained. */
  private nativeActivityPredecessor(session: AgentMuxStoredAgentSession) {
    if (session.nativeHandle?.kind !== 'provider') return undefined
    const retained = session.recoveryActivity?.run.runId === session.run.runId &&
      session.recoveryActivity.nativeSessionId === session.nativeHandle.sessionId ? session.recoveryActivity : undefined
    const live = this.nativeCurrentActivities.get(session.agentSessionId)
    const current = live?.runId === session.run.runId && live.event.nativeSessionId === session.nativeHandle.sessionId ? live : undefined
    if (current && retained && current.event.sourceId !== retained.sourceId) return { conflicted: true as const }
    return current && (!retained || current.conflicted || current.event.sequence >= retained.sequence) ? current : retained ? {
      runId: retained.run.runId, event: retained, admissionId: retained.promptSubmissionId,
      conflicted: false, invalidated: retained.state === 'unknown'
    } : undefined
  }

  /**
   * The input admission under which this exact native turn started. Its end inherits that
   * admission: an input admitted mid-turn may be merged into the turn, but the native end
   * does not prove that input was consumed, so it can never become that input's idle.
   */
  private nativeTurnAdmissionId(session: AgentMuxStoredAgentSession, event: AgentNativeActivityEvent): string | undefined {
    if (event.state !== 'idle') return session.promptCompletionAdmission?.submissionId
    const previous = this.nativeActivityPredecessor(session)
    return previous && 'event' in previous && previous.event.nativeTurnId === event.nativeTurnId ? previous.admissionId : undefined
  }

  private acceptsNativeCurrentActivity(session: AgentMuxStoredAgentSession, event: AgentNativeActivityEvent): boolean {
    if (!event.sourceId?.trim() || !Number.isSafeInteger(event.sequence) || event.sequence < 1 ||
        !['active', 'idle', 'unknown'].includes(event.state) ||
        session.nativeHandle?.kind !== 'provider' || event.nativeSessionId !== session.nativeHandle.sessionId ||
        (event.state !== 'unknown' && !event.nativeTurnId?.trim())) return false
    const previous = this.nativeActivityPredecessor(session)
    if (previous) {
      if (previous.conflicted || !('event' in previous)) return false
      if (event.sourceId !== previous.event.sourceId || event.sequence <= previous.event.sequence) return false
      // An input admitted during this turn can be merged into it; its end is still this turn's
      // end. The projection keeps it unknown until a native start, never an old turn's idle.
      if (event.state === 'idle' && (previous.event.state !== 'active' || previous.invalidated ||
          event.nativeTurnId !== previous.event.nativeTurnId)) return false
    } else if (event.state === 'idle') return false
    return true
  }

  /** A newer durable observation can retire a local fact, but cannot fabricate a live one. */
  private discardSupersededNativeActivity(session: AgentMuxStoredAgentSession): void {
    const live = this.nativeCurrentActivities.get(session.agentSessionId), retained = session.recoveryActivity
    if (live && (live.runId !== session.run.runId || live.event.nativeSessionId !== session.nativeHandle?.sessionId ||
        !live.conflicted && retained?.sourceId === live.event.sourceId && retained.sequence > live.event.sequence)) {
      this.nativeCurrentActivities.delete(session.agentSessionId)
    }
  }

  private parseNativeConfiguration(session: AgentMuxStoredAgentSession, value: unknown): AgentConfigurationSnapshot {
    const snapshot = parseAgentConfigurationSnapshot(value)
    if (snapshot.observation && snapshot.observation.nativeSessionId !== session.nativeHandle?.sessionId)
      throw new AgentMuxError('The native configuration observation belongs to another Session.', 'CONTROL_PROTOCOL_ERROR')
    return snapshot
  }

  /** A Provider sequence belongs to its original observation stream, never a reader-local counter. */
  private acceptNativeConfigurationRead(session: AgentMuxStoredAgentSession, snapshot: AgentConfigurationSnapshot | null,
    before: unknown): boolean {
    const sequence = snapshot?.observation?.sequence
    const watch = this.nativeConfigurationWatches.get(session.agentSessionId)
    if (!watch || watch.key !== sessionObservationSource(session) || watch.controller.signal.aborted)
      return this.nativeConfigurations.get(session.agentSessionId) === before
    if (sequence === undefined) {
      const unchanged = this.nativeConfigurations.get(session.agentSessionId) === before
      if (unchanged && snapshot?.observation?.state === 'unconfirmed' && !watch.unsupported) {
        this.nativeConfigurationWatches.delete(session.agentSessionId)
        watch.controller.abort(); watch.observer?.dispose()
        this.sessionObservationRetries.queue({ session, epoch: this.connectionEpoch }, 'native-configuration')
      }
      return unchanged
    }
    const retained = this.retainedNativeConfiguration(session)?.observation
    if (sequence < (watch.sequence ?? 0) || sequence < (retained?.sequence ?? 0)) return false
    watch.sequence = sequence
    return true
  }

  /** All readers and projections qualify the same original configuration cache. */
  private retainedNativeConfiguration(session: AgentMuxStoredAgentSession): AgentConfigurationSnapshot | null {
    const configuration = this.nativeConfigurations.get(session.agentSessionId)
    return configuration && sameRun(configuration.run, session.run) &&
      (!configuration.nativeSessionId || configuration.nativeSessionId === session.nativeHandle?.sessionId) &&
      configuration.actorId === session.nativeActor?.actorId &&
      (!configuration.acpBindingId || this.acp.hasBinding(session.agentSessionId, session.run)) ? configuration.snapshot : null
  }

  /** Retain one sample only at its original Session, Run, native identity and actor. */
  private retainedNativeInformation(session: AgentMuxStoredAgentSession): import('./agent-information.js').AgentRecoveryInformation | undefined {
    const original = session.recoveryInformation
    return original && sameRun(original.run, session.run) && original.snapshot.nativeSessionId === session.nativeHandle?.sessionId &&
      original.actorId === session.nativeActor?.actorId ? original : undefined
  }

  private invalidateNativeInformation(session: AgentMuxStoredAgentSession, issue: { code: string; message: string },
    source?: Pick<AgentNativeActivityEvent, 'sourceId' | 'sequence'>): import('./agent-information.js').AgentRecoveryInformation | undefined {
    const previous = this.retainedNativeInformation(session)
    if (!previous || source && (source.sourceId !== previous.snapshot.sourceId ||
        source.sequence <= Math.max(previous.snapshot.sequence ?? 0, previous.invalidatedThrough ?? 0))) return
    const { snapshot } = previous
    const fields = [snapshot.model ? 'model' : undefined, snapshot.plan ? 'plan' : undefined, snapshot.limits ? 'limits' : undefined]
      .filter((field): field is 'model' | 'plan' | 'limits' => field !== undefined)
    return { ...previous, ...(source ? { invalidatedThrough: source.sequence } : {}),
      snapshot: { ...snapshot, issues: [...snapshot.issues.filter(item => item.code !== issue.code),
        ...fields.map(field => ({ field, kind: 'unconfirmed' as const, ...issue }))] } }
  }

  private async invalidateRecoveryActivity(session: AgentMuxStoredAgentSession, receiptId: string, observedAt: number,
    source?: Pick<AgentNativeActivityEvent, 'sourceId' | 'sequence'>): Promise<AgentMuxStoredAgentSession> {
    if (!session.recoveryActivity && !subagentScopeMatches(session.nativeSubagents, session) && !session.recoveryInformation) return session
    return await this.updateExactAgentSession(session.agentSessionId, session.run, current => {
      if (!sameNativeHandle(current.nativeHandle, session.nativeHandle)) return current
      const information = this.invalidateNativeInformation(current, { code: 'AGENT_INFORMATION_OBSERVATION_UNCONFIRMED',
        message: 'The original information observer has an observation gap. The retained sample keeps its original time.' }, source)
      const children = subagentScopeMatches(current.nativeSubagents, current) ? invalidateSubagentSource(current.nativeSubagents, source) : undefined
      const main = current.recoveryActivity
      const invalidatesMain = main && (!source || main.sourceId === source.sourceId && source.sequence > main.sequence)
      if (!invalidatesMain && !children && !information) return current
      const next: AgentMuxStoredAgentSession = { ...current, updatedAt: Math.max(current.updatedAt, observedAt),
        ...(children ? { nativeSubagents: children } : {}), ...(information ? { recoveryInformation: information } : {}) }
      if (main && invalidatesMain) {
        const { interruption: _oldEnd, mainState: _oldMain, ...original } = main
        const revision = nextActivityEvidenceRevision(current)
        if (next.semanticStatus) next.semanticStatus = { ...next.semanticStatus, currentActivityRevision: revision }
        next.recoveryActivity = { ...original, state: 'unknown', evidenceRevision: revision,
          ...(source ? { sequence: source.sequence } : {}), hookReceiptId: receiptId, observedAt }
      }
      return next
    })
  }

  private async acceptHookEvent(envelope: NativeHookEnvelope, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const session = this.registry.findByRun(runRef(envelope.runId))
    if (
      !session ||
      session.agentSessionId !== envelope.agentSessionId ||
      session.providerId !== envelope.providerId
    ) return
    // This authenticated original binding can retain its receipt after Run end, but can no
    // longer establish current native identity, permissions or activity. Keep the diagnostic
    // record without fabricating a typed result or replaying the original operation.
    const retainUnconfirmedEndedHook = async (): Promise<void> => {
      const observedAt = Date.now(), code = 'AGENT_HOOK_OUTCOME_UNCONFIRMED'
      const message = 'The original Run ended before native Hook verification. Its receipt is retained; the native outcome is unconfirmed. No input, permission or recovery action was replayed.'
      const evidence = { source: 'native-hook' as const, run: { ...session.run }, hookReceiptId: envelope.receiptId, observedAt }
      await this.persistAndPublishTimeline({ type: 'upsert', agentSessionId: session.agentSessionId, item: {
        id: JSON.stringify(['unconfirmed-native-hook', envelope.runId, envelope.receiptId]), agentSessionId: session.agentSessionId,
        kind: 'lifecycle', status: 'complete', source: 'native-hook', createdAt: observedAt, updatedAt: observedAt,
        title: 'Native Hook verification unconfirmed', contentEligibility: 'unconfirmed',
        content: JSON.stringify({ eventName: envelope.eventName, payload: envelope.payload }),
        conversationDiagnostic: { code, message }
      } }, evidence, session.hostId, signal)
      this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId, code, message, evidence })
    }
    if (this.endedRuns.has(envelope.runId)) { await retainUnconfirmedEndedHook(); return }
    const provider = this.providers.get(envelope.providerId)
    const witness = await this.hookNativeWitness(session, envelope, signal)
    if (this.endedRuns.has(envelope.runId)) { await retainUnconfirmedEndedHook(); return }
    // Source change is an observation, never permission to apply the new conversation's semantics to the old binding.
    const protectedTarget = session.nativeHandle !== undefined
    // Partial process witnesses may omit a retained locator; an explicit contradiction cannot replace it.
    const witnessTargetMismatch = witness.handle && session.nativeHandle &&
      !matchesProviderNativeSessionTarget(session.nativeHandle, witness.handle) && !matchesProviderNativeSessionTarget(witness.handle, session.nativeHandle)
    if (witness.candidates || witnessTargetMismatch || witness.reason === 'native-witness-unavailable' || witness.reason === 'native-main-ambiguous') {
      const state = witnessTargetMismatch ? 'changed' as const : witness.candidates || witness.reason === 'native-main-ambiguous' ? 'ambiguous' as const : 'unknown' as const
      let next: AgentMuxStoredAgentSession
      try {
        next = await this.registry.update(session.agentSessionId, session.run, current => {
          if (!sameNativeHandle(current.nativeHandle, session.nativeHandle)) throw new AgentMuxError('Native binding changed while observing its Hook.', 'AGENT_NATIVE_CONFIRMATION_STALE')
          if (state === 'unknown' && current.nativeSourceObservation && sameRun(current.nativeSourceObservation.run, current.run) &&
              current.nativeSourceObservation.state !== 'unknown') return current
          if (current.nativeSourceObservation?.state === state && sameNativeHandle(current.observedNativeHandle, witnessTargetMismatch ? witness.handle : undefined) &&
            isDeepStrictEqual(current.nativeSourceObservation.candidates, witness.candidates)) return current
          const observedAt = Math.max(Date.now(), current.updatedAt + 1), next = { ...current,
            nativeSourceObservation: { state, run: { ...current.run }, observedAt, reason: witnessTargetMismatch ? 'current-main-differs' : witness.reason ?? 'frontend-selection-unconfirmed',
              ...(witness.candidates ? { candidates: witness.candidates } : {}) }, updatedAt: observedAt }
          if (witnessTargetMismatch) next.observedNativeHandle = { ...witness.handle! }
          else delete next.observedNativeHandle
          return next
        }, signal)
      } catch (error) {
        signal.throwIfAborted()
        const stale = error instanceof AgentMuxError && (error.code === 'AGENT_NATIVE_CONFIRMATION_STALE' || error.code === 'STALE_AGENT_SESSION')
        this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
          code: stale ? error.code : 'AGENT_NATIVE_IDENTITY_PERSIST_FAILED', message: stale ? error.message : 'The native source observation could not be saved. The Session, current Run and raw input remain available; Refresh retries observation.',
          evidence: { source: 'agentmux', run: { ...session.run }, observedAt: Date.now() } })
        throw error
      }
      // Persisted source facts precede their diagnostic so clients can present the exact owner.
      if (nativeTargetSourceUnconfirmed(next)) {
        const live = this.nativeCurrentActivities.get(session.agentSessionId)
        if (live?.runId === session.run.runId) live.invalidated = true
        await this.invalidateRecoveryActivity(next, envelope.receiptId, next.nativeSourceObservation!.observedAt)
      }
      this.publishSession(next)
      if (witness.reason === 'native-witness-unavailable' || witness.reason === 'native-main-ambiguous') this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
        code: 'AGENT_NATIVE_IDENTITY_UNCONFIRMED', message: 'Native Hook identity could not be confirmed from this Run. The Run and input remain available; Refresh the native Session observation to retry.',
        evidence: { source: 'agentmux', run: { ...session.run }, observedAt: next.nativeSourceObservation!.observedAt } })
      // A conflicting locator still has an authenticated Hook envelope; retain its neutral receipt.
      if (!witness.handle || witnessTargetMismatch && witness.handle.sessionId !== session.nativeHandle?.sessionId) return
    }
    const context: AgentProviderHookNormalizationContext = Object.freeze({
      ...(session.recoveryActivity?.run.runId === session.run.runId ? { nativeActivitySourceId: session.recoveryActivity.sourceId } : {}),
      ...(session.nativeSubagents ? { nativeSubagents: structuredClone(session.nativeSubagents) } : {}),
      ...(session.nativeHandle ? { nativeHandle: Object.freeze({ ...session.nativeHandle }) } : {}),
      ...(session.hookReceipt && sameRun(session.hookReceipt.run, session.run)
        ? { previousHookReceipt: Object.freeze({ ...session.hookReceipt,
          ...(session.hookReceipt.toolInvocation ? { toolInvocation: Object.freeze({ ...session.hookReceipt.toolInvocation }) } : {}) }) } : {}),
      ...(protectedTarget ? { protectedNativeTarget: true } : {}),
      ...(witness.childSessionIds ? { processNativeChildSessionIds: witness.childSessionIds } : {}),
      ...(witness.handle && !(protectedTarget && witnessTargetMismatch) ? { processNativeHandle: Object.freeze({ ...witness.handle }) } : {}),
      ...(hasSelectedNativeTarget(session) ? { nativeTargetMembershipOnly: true as const } : {}),
      ...(protectedTarget && witnessTargetMismatch ? { nativeTargetMismatch: true as const, nativeIdentityReason: 'resume-target-mismatch' } : witness.reason ? { nativeIdentityReason: witness.reason } : {})
    })
    const normalized = witnessTargetMismatch ? normalizeNativeHook(provider.hook, envelope, context) : provider.normalizeHook(envelope, context)
    const interactionSourceConfirmed = (stored: AgentMuxStoredAgentSession) => !witnessTargetMismatch && normalized.mainSubject &&
      normalized.subject?.kind === 'main' && stored.nativeHandle?.kind === 'provider' &&
      normalized.subject.nativeSessionId === stored.nativeHandle.sessionId
    const retainedInteractionEnd = (stored: AgentMuxStoredAgentSession, interaction: AgentMuxInteractionRequest) =>
      interactionSourceConfirmed(stored) ? agentNativeInteractionEnd(stored, interaction.kind, interaction.nativeToolCallId) : undefined
    let interactionAlreadyEnded = normalized.interaction !== undefined && retainedInteractionEnd(session, normalized.interaction) !== undefined
    if (normalized.mainSubject && provider.hook.nativeSessionTransition?.(normalized.eventName, envelope.payload ?? {})) {
      const previous = this.nativeCurrentActivities.get(session.agentSessionId)
      if (previous?.runId === session.run.runId) previous.invalidated = true
      await this.invalidateRecoveryActivity(session, envelope.receiptId, Date.now())
    }
    if (normalized.observationFailure && !normalized.currentActivity) {
      const source = normalized.observationFailure.source
      const observed = this.nativeCurrentActivities.get(session.agentSessionId)
      const live = observed?.event.nativeSessionId === session.nativeHandle?.sessionId ? observed : undefined
      const previous = live?.runId === session.run.runId ? live.event :
        session.recoveryActivity?.run.runId === session.run.runId ? session.recoveryActivity : undefined
      const sameSource = source && previous && previous.nativeSessionId === session.nativeHandle?.sessionId && source.sourceId === previous.sourceId
      const sameChildSource = source && subagentScopeMatches(session.nativeSubagents, session) && session.nativeSubagents.sourceId === source.sourceId
      const affectsTarget = sameSource ? source.sequence > previous.sequence : sameChildSource || normalized.mainSubject
      const saved = affectsTarget
        ? await this.invalidateRecoveryActivity(session, envelope.receiptId, normalized.status.observedAt, source) : session
      const applied = affectsTarget && sameNativeHandle(saved.nativeHandle, session.nativeHandle) &&
        (!saved.recoveryActivity || saved.recoveryActivity.hookReceiptId === envelope.receiptId)
      if (applied) {
        if (live?.runId === session.run.runId) live.invalidated = true
      } else this.discardSupersededNativeActivity(saved)
      const observation = { run: { ...session.run }, phase: 'binding' as const,
        code: normalized.observationFailure.code, message: normalized.observationFailure.message,
        ...(session.nativeHandle ? { nativeTarget: session.nativeHandle } : {}), observedAt: normalized.status.observedAt }
      if (applied) {
        this.hookIngressObservations.set(session.agentSessionId, observation)
      }
      this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
        code: observation.code, message: observation.message,
        evidence: { source: 'agentmux', run: { ...session.run }, observedAt: observation.observedAt } })
      this.publishSession(saved)
      return
    }
    if (protectedTarget && normalized.nativeHandle && session.nativeHandle && (
      normalized.nativeHandle.kind !== session.nativeHandle.kind ||
      normalized.nativeHandle.sessionId !== session.nativeHandle.sessionId ||
      (normalized.nativeHandle.kind === 'provider' && session.nativeHandle.kind === 'provider' && (
        normalized.nativeHandle.providerId !== session.nativeHandle.providerId ||
        (normalized.nativeHandle.transcriptPath !== undefined && session.nativeHandle.transcriptPath !== undefined &&
          normalized.nativeHandle.transcriptPath !== session.nativeHandle.transcriptPath)))
    )) {
      const message = 'Continued native identity is unconfirmed. The original stored conversation and current Run are retained.'
      this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId, code: 'AGENT_NATIVE_IDENTITY_UNCONFIRMED', message,
        evidence: { source: 'agentmux', run: { ...session.run }, observedAt: normalized.status.observedAt } })
      throw new AgentMuxError(message, 'AGENT_NATIVE_IDENTITY_UNCONFIRMED')
    }
    // Original native results are historical records. Current-activity ordering, a newer
    // turn or a later CAS winner may reject their projection, never their original evidence.
    const outcomeMutations = normalized.timeline.filter(mutation => normalized.mainSubject && !witnessTargetMismatch &&
      mutation.type !== 'update' && mutation.item.turnOutcome)
    for (const mutation of outcomeMutations) {
      await this.persistAndPublishTimeline(mutation, { source: 'native-hook', observedAt: normalized.status.observedAt,
        run: { ...session.run }, hookReceiptId: envelope.receiptId }, session.hostId, signal)
    }
    if (this.endedRuns.has(envelope.runId)) return
    const canPromoteLocator = !witnessTargetMismatch
    const precedingInteractionReceiptId = normalized.interaction?.nativeToolCallId &&
      !projectNativeHookToolFields(provider.hook, normalized.eventName, envelope.payload ?? {}).reportedToolCallId ? context.previousHookReceipt?.id : undefined
    const activityId = JSON.stringify(['activity-state', 'native-hook', session.run.runId, envelope.receiptId])
    const nativeActivity = normalized.currentActivity
    const observedActivity = this.nativeCurrentActivities.get(session.agentSessionId)
    const previousActivity = observedActivity?.event.nativeSessionId === session.nativeHandle?.sessionId ? observedActivity : undefined
    if ((nativeActivity || normalized.childActivity) && (agentSubagentActivityUnconfirmed(normalized.subagentSessions ?? (subagentScopeMatches(session.nativeSubagents, session) ? session.nativeSubagents : undefined), previousActivity?.runId === session.run.runId ? previousActivity.event.sourceId : undefined) || nativeActivity && (
        previousActivity?.runId === session.run.runId && nativeActivity.sourceId !== previousActivity.event.sourceId ||
        session.recoveryActivity?.run.runId === session.run.runId && nativeActivity.sourceId !== session.recoveryActivity.sourceId))) {
      if (previousActivity?.runId === session.run.runId) {
        previousActivity.invalidated = true
        previousActivity.conflicted = true
      }
      this.hookIngressObservations.set(session.agentSessionId, { run: { ...session.run }, phase: 'binding',
        ...(session.nativeHandle ? { nativeTarget: session.nativeHandle } : {}),
        code: 'AGENT_NATIVE_ACTIVITY_UNAVAILABLE', observedAt: normalized.status.observedAt,
        message: 'Native activity identity or source continuity is unconfirmed for this Run. The original Session, Run and input remain available; a subsequent original-identity Run can establish a fresh source.' })
      const diagnosed = await this.updateExactAgentSession(session.agentSessionId, session.run, current => {
        if (!sameNativeHandle(current.nativeHandle, session.nativeHandle) || !normalized.subject) return current
        const children = nextSubagentSessions(provider.hook, { ...envelope, eventName: normalized.eventName },
          { ...context, nativeHandle: current.nativeHandle, nativeSubagents: current.nativeSubagents,
            nativeActivitySourceId: current.recoveryActivity?.sourceId ?? context.nativeActivitySourceId }, normalized.subject, normalized.status.observedAt)
        return children ? { ...current, nativeSubagents: children, updatedAt: Math.max(current.updatedAt, normalized.status.observedAt) } : current
      })
      const saved = await this.invalidateRecoveryActivity(diagnosed, envelope.receiptId, normalized.status.observedAt)
      this.publishSession(saved)
      return
    }
    // Ordered source positions are independent of wall clocks and task completion.
    // A late native start must not update semanticStatus before this same fence.
    if (nativeActivity && !this.acceptsNativeCurrentActivity(
      session.nativeHandle || !normalized.nativeHandle ? session : { ...session, nativeHandle: normalized.nativeHandle }, nativeActivity)) return
    const knownActivity = session.activityCommit?.latest.id === activityId || session.activityCommit?.pending?.id === activityId
    if (knownActivity) {
      await this.flushAgentActivity(session)
      return
    }
    // Recheck retained turn facts at ingress and inside CAS; the local phase is only a cache.
    const phaseFor = (current: AgentMuxStoredAgentSession) => {
      const activity = current.recoveryActivity
      const retainedEnd = activity?.run.runId === current.run.runId && activity.mainState === 'idle' &&
        !activityEvidenceSupersedes(current.semanticStatus, activity)
      // Another Core owner may have accepted the end after our cached in-turn observation.
      if (retainedEnd || agentTurnEndEvidence(current) ||
          current.semanticStatus?.nativeTurnId && (current.semanticStatus.state === 'done' || current.semanticStatus.state === 'error') &&
          agentNativeTurnEnd(current, current.semanticStatus.nativeTurnId)) return 'turn-ended'
      if (activity?.run.runId === current.run.runId && activity.mainState === 'active' &&
          !activityEvidenceSupersedes(current.semanticStatus, activity) ||
          current.semanticStatus?.state === 'working' && activityEvidenceSupersedes(current.semanticStatus, activity)) return 'in-turn'
      return this.hookTurnPhases.get(envelope.runId)
    }
    const turnPhase = phaseFor(session)
    // A final native yield ends this main turn even when its background work is unknown.
    // This suppresses late tools only; it grants no task outcome or input permission.
    const nextTurnPhase = nativeActivity?.mainState === 'idle' ? 'turn-ended' : hookTurnPhaseAfter(normalized.lifecycleEvent)
    // 闸门的前提是「收尾之后要再动工必先开新一轮」。这家 Provider 若声明不出任何重开事件，前提不成立，
    // 抑制就会从可逆退化成永久——所以把前提可满足性算出来喂进去，而不是让闸门默认它成立。
    // A Provider contributing native turn outcomes owns completion, including after tool Hooks.
    // An ordinary Stop proves a yield; it cannot prove success or overwrite that outcome.
    const nativeEnd = provider.observeSessionStatus !== undefined
    const semanticRuleApplies = !(nativeEnd && normalized.mainSubject && normalized.lifecycleEvent === 'turn-end') &&
      (normalized.semanticState !== 'unknown' || normalized.lifecycleEvent === 'turn-end')
    const providerCanReopen = provider.hook.rules.some(rule => eventNamesCanReopenTurn(rule.events, rule.lifecycleEvent, provider.hook.lifecycle))
    let updatesSemanticStatus = !interactionAlreadyEnded && semanticRuleApplies &&
      hookEventUpdatesSemanticStatus(turnPhase, normalized.lifecycleEvent, providerCanReopen)
    // A tool end reports that one call finished and never starts work, so it cannot retire an accepted
    // native idle, live or durable. Only a start can; a late end still settles its exact request.
    const retiresNativeIdle = normalized.lifecycleEvent !== 'tool-use-end'
    if (updatesSemanticStatus && acceptsAgentActivityState(session.activityCommit, session.run, normalized.status)) {
      // A replay can outlive the recent display window. Only inspect its original activity.
      try {
        if (await this.store.hasCapturedActivity(session.agentSessionId, activityId)) {
          await this.flushAgentActivity(session)
          return
        }
      } catch (error) {
        this.publishActivityFailure(session, error, normalized.status.observedAt)
        // Cannot distinguish a late receipt from a new transition while its history is unreadable.
        // Keep the confirmed latest state; reject only this unconfirmed attribution.
        const latest = session.activityCommit?.latest.activityState
        if (session.activityCommit?.latestCommitted || (latest && 'boundary' in latest && latest.boundary === 'history-gap')) {
          await this.persistActivityBoundary(session, 'history-gap', normalized.status.observedAt)
          return
        }
      }
    }
    // The end's optional output cursor may be unavailable during a Runtime disconnect.
    // Preserve the native end without inventing a cursor or swallowing another failure.
    const stopRun = normalized.lifecycleEvent === 'turn-end'
      ? await this.observeHookRun(session.run.runId, signal).catch((error: unknown) => {
          if (error instanceof AgentMuxError && error.code === 'CTXMUX_DISCONNECTED') return null
          throw error
        })
      : null
    const decision = () => ({ activityApplied: updatesSemanticStatus || normalized.childActivity === true || nativeActivity !== undefined,
        lifecycleApplied: normalized.lifecycleEvent !== undefined && normalized.lifecycleEvent !== null && (updatesSemanticStatus || normalized.lifecycleEvent === 'turn-end'),
        reason: nativeActivity ? 'main-current-activity-applied' : updatesSemanticStatus ? 'main-semantic-applied' : normalized.childActivity ? 'proven-child-activity' :
          normalized.subject?.kind === 'main' ? normalized.semanticState !== 'unknown' ? 'main-turn-already-ended' : 'no-semantic-rule' :
          normalized.subject?.kind === 'child' ? 'child-observation-only' : normalized.subject?.reason ?? 'no-semantic-rule' })
    const receipt = {
      id: envelope.receiptId,
      providerId: session.providerId,
      agentSessionId: session.agentSessionId,
      run: { ...session.run },
      eventName: normalized.eventName,
      ...(normalized.nativeTurnId ? { nativeTurnId: normalized.nativeTurnId } : {}),
      ...(normalized.toolInvocation ? { toolInvocation: normalized.toolInvocation } : {}),
      ...(normalized.lifecycleEvent !== undefined ? { lifecycleEvent: normalized.lifecycleEvent } : {}),
      observedAt: normalized.status.observedAt,
      ...(normalized.subject ? { subject: normalized.subject } : {}),
      decision: decision(),
      ...(stopRun ? { outputCursorBytes: stopRun.latestOutputBytes } : {})
    }
    const completion = normalized.interactionCompletion
    if (completion && (
      typeof completion.nativeToolCallId !== 'string' || !completion.nativeToolCallId.trim() ||
      (completion.kind !== 'question' && completion.kind !== 'permission') || completion.agentSessionId !== session.agentSessionId ||
      completion.evidence.source !== 'native-hook' ||
      completion.evidence.run?.runId !== session.run.runId ||
      completion.evidence.hookReceiptId !== receipt.id
    )) throw new AgentMuxError('Provider interaction completion does not match its native Hook receipt.', 'INVALID_AGENT_INTERACTION')
    // Native source and main-subject qualification belong to normalization and the
    // exact native-handle CAS below. Within that source, a call can have several Hook receipts.
    const sameNativeCall = (left: AgentMuxInteractionRequest, right: AgentMuxInteractionRequest) =>
      Boolean(left.nativeToolCallId) && left.nativeToolCallId === right.nativeToolCallId && left.kind === right.kind &&
      left.agentSessionId === right.agentSessionId && left.evidence.source === 'native-hook' && right.evidence.source === 'native-hook' &&
      left.evidence.run?.runId !== undefined && left.evidence.run.runId === right.evidence.run?.runId
    const matchesCompletion = (request: AgentMuxInteractionRequest) => completion !== undefined &&
      request.kind === completion.kind && request.nativeToolCallId === completion.nativeToolCallId &&
      request.agentSessionId === session.agentSessionId && request.evidence.source === 'native-hook' &&
      request.evidence.run?.runId === session.run.runId
    const keepsCurrentReceipt = normalized.subject?.kind !== 'foreign' && normalized.subject?.kind !== 'unknown'
    const persistReceipt = (
      current: AgentMuxStoredAgentSession
    ): AgentMuxStoredAgentSession => {
      signal.throwIfAborted()
      if (!sameNativeHandle(current.nativeHandle, session.nativeHandle)) throw new AgentMuxError('Native binding changed before Hook publication.', 'AGENT_NATIVE_CONFIRMATION_STALE')
      interactionAlreadyEnded = normalized.interaction !== undefined && retainedInteractionEnd(current, normalized.interaction) !== undefined
      updatesSemanticStatus = !interactionAlreadyEnded && semanticRuleApplies &&
        hookEventUpdatesSemanticStatus(phaseFor(current), normalized.lifecycleEvent, providerCanReopen)
      receipt.decision = decision()
      if (nativeActivity && !this.acceptsNativeCurrentActivity(
        current.nativeHandle || !normalized.nativeHandle ? current : { ...current, nativeHandle: normalized.nativeHandle }, nativeActivity)) return current
      const nativeReadiness = current.terminalPromptReadiness?.source === 'native-stop'
        ? current.terminalPromptReadiness : undefined
      const existingReadiness = nativeReadiness && (
        nativeReadiness.id === receipt.id ||
        (nativeReadiness.observedAt !== undefined && receipt.observedAt <= nativeReadiness.observedAt)
      ) ? nativeReadiness
        : undefined
      let persistedReceipt = normalized.lifecycleEvent === 'turn-end' &&
        existingReadiness?.id === receipt.id && existingReadiness.outputCursorBytes !== undefined
        ? { ...receipt, outputCursorBytes: existingReadiness.outputCursorBytes }
        : receipt
      if (!witnessTargetMismatch && provider.hook.toolInvocation) {
        // Another Core may have observed a second open call since normalization.
        // Recompute only the pure Provider contribution from the actual CAS state;
        // normalization must not replay lifecycle publication.
        const toolInvocation = projectNativeHookToolInvocation(provider.hook, normalized.eventName, envelope.payload ?? {}, {
          ...(current.nativeHandle ? { nativeHandle: Object.freeze({ ...current.nativeHandle }) } : {}),
          ...(current.hookReceipt && sameRun(current.hookReceipt.run, current.run)
            ? { previousHookReceipt: Object.freeze({ ...current.hookReceipt,
              ...(current.hookReceipt.toolInvocation ? { toolInvocation: Object.freeze({ ...current.hookReceipt.toolInvocation }) } : {}) }) } : {})
        }, normalized.mainSubject)
        const { toolInvocation: _staleToolInvocation, ...currentReceipt } = persistedReceipt
        persistedReceipt = { ...currentReceipt, ...(toolInvocation ? { toolInvocation } : {}) }
      }
      if (interactionAlreadyEnded) persistedReceipt = { ...persistedReceipt,
        decision: { activityApplied: false, lifecycleApplied: false, reason: 'native-interaction-already-ended' } }
      const { turnUsage: _staleTurnUsage, ...currentBase } = current
      if (nextTurnPhase === 'in-turn' && nativeReadiness) {
        delete currentBase.terminalPromptReadiness
      }
      if (witness.handle && canPromoteLocator && normalized.nativeHandle) delete currentBase.observedNativeHandle
      if (witness.handle && !witness.candidates && !witnessTargetMismatch && normalized.mainSubject) delete currentBase.nativeSourceObservation
      const promotedHandle = witness.handle ?? normalized.nativeHandle
      let childState = !witnessTargetMismatch && normalized.subject ? nextSubagentSessions(provider.hook,
        { ...envelope, eventName: normalized.eventName }, { ...context, nativeActivitySourceId: current.recoveryActivity?.sourceId ?? context.nativeActivitySourceId, ...(current.nativeHandle ? { nativeHandle: current.nativeHandle } : {}),
          ...(current.nativeSubagents ? { nativeSubagents: current.nativeSubagents } : {}) }, normalized.subject, normalized.status.observedAt) : undefined
      if (normalized.observationFailure && nativeActivity && subagentScopeMatches(current.nativeSubagents, current)) {
        childState = invalidateSubagentSource(current.nativeSubagents, nativeActivity) ?? childState
      }
      const next: AgentMuxStoredAgentSession = {
        ...currentBase,
        ...(childState ? { nativeSubagents: childState } : {}),
        updatedAt: Math.max(current.updatedAt, normalized.status.observedAt),
        ...(keepsCurrentReceipt ? { hookReceipt: persistedReceipt } : {}),
        ...(!updatesSemanticStatus || interactionAlreadyEnded
          ? {}
          : (() => {
              const semanticStatus = transitionAgentSemanticStatus(current.semanticStatus, normalized.status)
              return { semanticStatus,
                ...(acceptsAgentActivityState(current.activityCommit, current.run, semanticStatus) ? {
                  activityCommit: advanceAgentActivityCommit(current.activityCommit, {
                    id: activityId, source: 'native-hook', createdAt: normalized.status.observedAt,
                    activityState: { run: { ...current.run }, state: semanticStatus.state,
                      ...(semanticStatus.stateEnteredAt === undefined ? {} : { stateEnteredAt: semanticStatus.stateEnteredAt }) }
                  })
                } : {}) }
            })()),
        ...(normalized.lifecycleEvent === 'turn-end'
          ? {
              terminalPromptReadiness: existingReadiness ?? {
                source: 'native-stop' as const,
                id: receipt.id,
                run: { ...current.run },
                observedAt: receipt.observedAt,
                ...(stopRun ? { outputCursorBytes: stopRun.latestOutputBytes } : {})
              }
            }
          : {}),
        ...(witness.handle && witnessTargetMismatch && !(canPromoteLocator && normalized.nativeHandle) ? { observedNativeHandle: witness.handle } : {}),
        ...(normalized.nativeHandle && canPromoteLocator ? {
          nativeHandle: { ...promotedHandle!,
            ...(promotedHandle?.kind === 'provider' && current.nativeHandle?.kind === 'provider' &&
              matchesProviderNativeSessionTarget(promotedHandle, current.nativeHandle) && promotedHandle.transcriptPath === undefined &&
              current.nativeHandle.transcriptPath ? { transcriptPath: current.nativeHandle.transcriptPath } : {}) },
          nativeBinding: { source: current.nativeBinding?.source === 'semantic-resume-target' &&
              hasCurrentNativeMainBinding({ ...current, hookReceipt: persistedReceipt })
            ? (witness.handle ? 'process-witness' as const : 'native-hook' as const)
            : current.nativeBinding?.source ?? (witness.handle ? 'process-witness' as const : 'native-hook' as const), run: { ...current.run }, observedAt: normalized.status.observedAt }
        } : {}),
        // turnUsage 三分支权威解析。清空这一半与上面把 turnUsage 从 ...currentBase 里 destructure 掉
        // 的那半成对（同 fix #1 陷阱）：turnUsage 已从基础展开剔出，此处「不写入」等于「清掉」，而非「保留」。
        // 1) 本条回执带 usage → 用新的（fresh number wins）。
        // 2) 无 usage 且原生主主体贡献真实主轮 turn-end → 清掉；子主体与 provisional Stop 不清主用量：
        //    已知子任务收口可贡献聚合成功，但其用量缺席不能替代主轮读取失败，须保留真实 parent 样本。
        //    收尾本该带用量，它没带说明这一 turn 的用量读取失败（读 transcript 失败/竞态截断/记录落在
        //    256KiB 窗口外），把上一 turn 的数字继续挂在「Last turn」标签下是撒谎，清掉让 UI 落回等待记号「—」。
        // 3) 无 usage 且是 mid-turn 事件 → 保留上一 turn 的值：迟到的不带 usage 事件不该抹掉刚采到的那一 turn。
        ...(normalized.turnUsage
          ? { turnUsage: normalized.turnUsage }
          : normalized.lifecycleEvent === 'turn-end' && normalized.mainSubject
            ? {}
            : current.turnUsage
              ? { turnUsage: current.turnUsage }
              : {})
      }
      if (nativeActivity && this.acceptsNativeCurrentActivity(next, nativeActivity)) {
        const promptSubmissionId = this.nativeTurnAdmissionId(next, nativeActivity)
        next.recoveryActivity = { ...structuredClone(nativeActivity), run: { ...current.run }, hookReceiptId: receipt.id,
          observedAt: receipt.observedAt, ...(promptSubmissionId ? { promptSubmissionId } : {}) }
      }
      if (next.recoveryActivity && next.nativeHandle?.kind === 'provider' && next.recoveryActivity.nativeSessionId !== next.nativeHandle.sessionId) delete next.recoveryActivity
      const continuity = normalized.continuity, nativeTarget = next.nativeHandle
      if (!witnessTargetMismatch && continuity && normalized.mainSubject && normalized.subject?.kind === 'main' &&
        normalized.agentSessionId === current.agentSessionId && normalized.providerId === current.providerId && sameRun(normalized.run, current.run) &&
        current.hookToken === session.hookToken && current.hookBindingId === session.hookBindingId &&
        current.nativeHandle?.kind === 'provider' && nativeTarget?.kind === 'provider' && continuity.nativeSessionId === current.nativeHandle.sessionId &&
        matchesProviderNativeSessionTarget(current.nativeHandle, nativeTarget)) {
        for (const root of Object.values(current.continuityOperations ?? {})) {
          const supervision = root.supervision, attempt = supervision && current.continuityOperations?.[supervision.activeAttemptOperationId]
          if (!supervision || root.agentSessionId !== current.agentSessionId || supervision.phase === 'cancelled' ||
            !attempt?.newRun || !sameRun(attempt.newRun, current.run) ||
            !matchesProviderNativeSessionTarget(root.nativeTarget, nativeTarget) ||
            !matchesProviderNativeSessionTarget(root.nativeTarget, attempt.nativeTarget) || !matchesProviderNativeSessionTarget(attempt.nativeTarget, nativeTarget)) continue
          if (continuity.kind === 'context-restored') {
            if (supervision.cancellation || supervision.phase === 'settled' || supervision.contextEvidence && sameRun(supervision.contextEvidence.run, current.run)) continue
            const updated = { ...root, supervision: { ...supervision, contextEvidence: { source: 'native-hook' as const,
              run: { ...current.run }, nativeTarget: structuredClone(nativeTarget), hookReceiptId: receipt.id, observedAt: receipt.observedAt } } }
            next.continuityOperations = { ...next.continuityOperations, [root.operationId]: updated }
            if (next.continuity?.operationId === root.operationId) next.continuity = updated
          } else if (continuity.kind === 'explicit-user-cancelled') {
            if (supervision.phase === 'settled' && supervision.reason !== 'context-observed') continue
            const updated = { ...root, supervision: { ...supervision, phase: 'cancelled' as const, reason: 'explicit-native-cancellation',
              observedAt: receipt.observedAt, cancellation: { source: 'native-hook' as const, run: { ...current.run },
                nativeTarget: structuredClone(nativeTarget), operationId: continuity.nativeOperationId, hookReceiptId: receipt.id, observedAt: receipt.observedAt } } }
            delete updated.supervision.nextAttemptAt
            next.continuityOperations = { ...next.continuityOperations, [root.operationId]: updated }
            if (next.continuity?.operationId === root.operationId) next.continuity = updated
          }
        }
      }
      if ((updatesSemanticStatus || nativeActivity || childState !== undefined) && next.semanticStatus) {
        const revision = nextActivityEvidenceRevision(current)
        const mainSemantic = updatesSemanticStatus && normalized.mainSubject && !normalized.childActivity
        next.semanticStatus = { ...next.semanticStatus, currentActivityRevision: revision,
          ...(mainSemantic ? { evidenceRevision: revision } : current.semanticStatus?.evidenceRevision === undefined
            ? {} : { evidenceRevision: current.semanticStatus.evidenceRevision }) }
        if (next.recoveryActivity && (mainSemantic || nativeActivity)) {
          // A new main fact orders its retained predecessor; a child cannot order old main evidence.
          next.recoveryActivity = { ...next.recoveryActivity,
            evidenceRevision: nativeActivity ? revision : next.recoveryActivity.evidenceRevision ?? 1 }
        }
      }
      const pending = current.pendingInteraction
      if (completion && interactionSourceConfirmed(next) && next.nativeHandle &&
          (completion.kind === 'question' || [pending?.request, ...(pending?.additionalRequests ?? [])].some(request =>
            request !== undefined && matchesCompletion(request)))) {
        const calls = nativeInteractionEndScopeMatches(next) ? next.nativeInteractionEnds!.calls : {}
        const key = JSON.stringify([completion.kind, completion.nativeToolCallId])
        const end = Object.hasOwn(calls, key) ? calls[key]! : { kind: completion.kind,
          nativeToolCallId: completion.nativeToolCallId, hookReceiptId: receipt.id, observedAt: receipt.observedAt }
        next.nativeInteractionEnds = { run: { ...next.run }, providerId: next.providerId,
          nativeHandle: structuredClone(next.nativeHandle), calls: { ...calls, [key]: end } }
      }
      if (completion && pending && matchesCompletion(pending.request)) {
        for (const operation of Object.values(current.interactionOperations ?? {})) {
          if (sameRun(operation.run, current.run) && isDeepStrictEqual(agentInteractionRequestTarget(operation.expectedRequest), agentInteractionRequestTarget(pending.request))) {
            next.interactionOperations = interactionReceiptPatch(next, operation.operationId, { nativeCompleted: structuredClone(completion.evidence) }).interactionOperations!
          }
        }
        // Older observations can already have saved several receipts for this call.
        // Its exact completion settles all of them, while the original response keeps its own ACK state.
        const additionalRequests = (pending.additionalRequests ?? []).filter(request => !matchesCompletion(request))
        const { additionalRequests: _previous, ...original } = pending
        const completed = { ...original, nativeCompleted: structuredClone(completion.evidence),
          ...(additionalRequests.length ? { additionalRequests } : {}) }
        if (pending.response && !agentInteractionResponseSettled(completed)) next.pendingInteraction = completed
        else {
          const [request, ...remaining] = additionalRequests
          if (request) next.pendingInteraction = { request, ...(remaining.length ? { additionalRequests: remaining } : {}) }
          else delete next.pendingInteraction
        }
      }
      if (completion && next.pendingInteraction?.additionalRequests?.length) {
        const additionalRequests = next.pendingInteraction.additionalRequests.filter(request =>
          !matchesCompletion(request))
        const { additionalRequests: _previous, ...active } = next.pendingInteraction
        next.pendingInteraction = { ...active, ...(additionalRequests.length ? { additionalRequests } : {}) }
      }
      if (normalized.interaction) {
        const { nativeToolCallId: _unconfirmedCall, ...unboundInteraction } = normalized.interaction
        let interaction: AgentMuxInteractionRequest = precedingInteractionReceiptId && (current.hookReceipt?.id !== precedingInteractionReceiptId ||
          JSON.stringify(current.nativeHandle ?? null) !== JSON.stringify(context.nativeHandle ?? null))
          ? unboundInteraction : normalized.interaction
        if (interaction.kind === 'permission' && envelope.permissionCallback && provider.hook.permissionDecision?.eventName === normalized.eventName) {
          const { nativeToolCallId: _notReportedByCallback, ...originalCallback } = interaction
          // A callback's own invocation identity may be reported by its Provider (including
          // its native module). Never borrow a preceding call's identity to settle this pipe.
          const callbackToolCallId = projectNativeHookToolFields(provider.hook, normalized.eventName, envelope.payload ?? {}).reportedToolCallId
          interaction = { ...originalCallback, ...(callbackToolCallId ? { nativeToolCallId: callbackToolCallId } : {}), permissionHook: { receiptId: receipt.id,
            ...(current.nativeHandle?.kind === 'provider' ? { nativeSessionId: current.nativeHandle.sessionId } : {}),
            ...(normalized.nativeTurnId ? { nativeTurnId: normalized.nativeTurnId } : {}),
            ...(!this.hookServer.hasPermissionCallback(current.agentSessionId, current.run.runId, receipt.id) ? { closed: 'abstained' as const } : {}) } }
          if (interaction.kind === 'permission') {
            const end = permissionNativeTurnEnd(current, interaction)
            if (end && interaction.permissionHook) interaction = { ...interaction,
              permissionHook: { ...interaction.permissionHook, nativeTurnEnded: { recordId: end.recordId, observedAt: end.observedAt } } }
          }
        }
        if (
          interaction.agentSessionId !== current.agentSessionId ||
          interaction.evidence.source !== 'native-hook' ||
          interaction.evidence.run?.runId !== current.run.runId ||
          interaction.evidence.hookReceiptId !== receipt.id
        ) {
          throw new AgentMuxError(
            'Provider interaction does not match its native Hook receipt.',
            'INVALID_AGENT_INTERACTION'
          )
        }
        const previous = next.pendingInteraction
        // Every matching Provider hook reports the same native call again (one per registered
        // command). It is the same request, not a second one; its own completion settles it.
        if (retainedInteractionEnd(next, interaction)) {
          // Keep this original Hook receipt without reopening an already completed native call.
        } else if (!previous) next.pendingInteraction = { request: structuredClone(interaction) }
        else if (previous.request.id !== interaction.id && !sameNativeCall(previous.request, interaction) &&
          !previous.additionalRequests?.some(request => request.id === interaction.id || sameNativeCall(request, interaction))) {
          // Preserve both observations instead of guessing which UI is active or refusing the Hook.
          const additionalRequests = [...(previous.additionalRequests ?? []), structuredClone(interaction)]
          if (previous.nativeCompleted && (!previous.response || agentInteractionResponseSettled(previous))) {
            const [request, ...remaining] = additionalRequests
            next.pendingInteraction = { request: request!, ...(remaining.length ? { additionalRequests: remaining } : {}) }
          } else next.pendingInteraction = { ...previous, additionalRequests }
        }
      }
      if (normalized.nativeInformation && normalized.mainSubject && !witnessTargetMismatch && next.hookReceipt?.id === receipt.id &&
          next.nativeHandle?.kind === 'provider' && normalized.nativeInformation.nativeSessionId === next.nativeHandle.sessionId) {
        const information = normalized.nativeInformation, previous = this.retainedNativeInformation(next)
        if (previous && previous.snapshot.sourceId !== information.sourceId) {
          const invalidated = this.invalidateNativeInformation(next, { code: 'AGENT_INFORMATION_SOURCE_CHANGED',
            message: 'The original information observer changed. The retained sample is unconfirmed.' })
          if (invalidated) next.recoveryInformation = invalidated
        } else if (!previous || information.sequence !== undefined && information.sequence >
          Math.max(previous.snapshot.sequence ?? 0, previous.invalidatedThrough ?? 0) || information.sequence === undefined && information.observedAt > previous.snapshot.observedAt) {
          next.recoveryInformation = { run: next.run, snapshot: information, ...(next.nativeActor ? { actorId: next.nativeActor.actorId } : {}) }
        }
      }
      if (normalized.observationFailure) {
        const information = this.invalidateNativeInformation(next, { code: 'AGENT_INFORMATION_OBSERVATION_UNCONFIRMED',
          message: 'The original information observer has an observation gap. The retained sample keeps its original time.' }, normalized.observationFailure.source)
        if (information) next.recoveryInformation = information
      }
      return next
    }
    const toolMutation = normalized.timeline.length === 1 && normalized.timeline[0]?.type !== 'update' &&
      normalized.timeline[0]?.item.kind === 'tool_call' ? normalized.timeline[0] : undefined
    let batchedTimeline: AgentMuxMetadataTimelineResult | undefined
    const saveReceipt = async (): Promise<AgentMuxStoredAgentSession> => {
      batchedTimeline = undefined
      const result = await this.registry.updateWithTimeline(session.agentSessionId, session.run, current => {
        const next = persistReceipt(current)
        // The original CAS state decides this optimization; a prior snapshot cannot qualify it.
        const steady = toolMutation && (normalized.lifecycleEvent === 'tool-use-start' || normalized.lifecycleEvent === 'tool-use-end') &&
          normalized.mainSubject && normalized.subject?.kind === 'main' && !witnessTargetMismatch &&
          !normalized.interaction && !normalized.continuity && !normalized.continuityObservationFailure && !normalized.childActivity &&
          isDeepStrictEqual(current.pendingInteraction, next.pendingInteraction) &&
          isDeepStrictEqual(current.nativeInteractionEnds, next.nativeInteractionEnds) &&
          isDeepStrictEqual(current.interactionOperations, next.interactionOperations) &&
          next !== current && next.hookReceipt?.id === receipt.id && current.hookReceipt?.id !== receipt.id &&
          sameNativeHandle(current.nativeHandle, next.nativeHandle) && isDeepStrictEqual(current.activityCommit, next.activityCommit) &&
          !next.activityCommit?.pending && (!next.activityCommit || next.activityCommit.latestCommitted) &&
          isDeepStrictEqual(current.terminalPromptReadiness, next.terminalPromptReadiness)
        return { session: next, ...(steady ? { mutation: toolMutation } : {}) }
      }, signal)
      batchedTimeline = result.timeline
      return result.session
    }
    let next: AgentMuxStoredAgentSession
    try {
      next = await saveReceipt()
    } catch (error) {
      if (!(error instanceof AgentMuxError) || error.code !== 'STALE_AGENT_SESSION') throw error
      await this.registry.load(session.hostId)
      signal.throwIfAborted()
      const canonical = this.requireAgentSession(session.agentSessionId)
      if (!sameRun(canonical.run, session.run)) {
        throw new AgentMuxError(
          'Agent Session changed while adopting its native Hook receipt.',
          'STALE_AGENT_SESSION'
        )
      }
      next = canonical.hookReceipt?.id === receipt.id
        ? canonical
        : await saveReceipt()
    }
    signal.throwIfAborted()
    if (nativeActivity && next.recoveryActivity?.hookReceiptId !== receipt.id) {
      this.discardSupersededNativeActivity(next)
      return
    }
    if (nativeActivity) {
      // CAS may have admitted a new prompt while this receipt was being saved.
      // Such a claim consumes idle and cannot be crossed by an old turn end.
      if (next.recoveryActivity?.hookReceiptId === receipt.id && next.recoveryActivity.sourceId === nativeActivity.sourceId &&
          next.recoveryActivity.sequence === nativeActivity.sequence || this.acceptsNativeCurrentActivity(next, nativeActivity)) {
        this.nativeCurrentActivities.set(next.agentSessionId, { event: structuredClone(nativeActivity), runId: next.run.runId,
          admissionId: next.recoveryActivity?.promptSubmissionId,
          ...(nativeActivity.state !== 'unknown' && nativeActivity.nativeTurnId ? { fact: {
            ...nativeActivity, state: nativeActivity.state, nativeTurnId: nativeActivity.nativeTurnId,
            source: 'native-hook', run: { ...next.run }, hookReceiptId: receipt.id, observedAt: receipt.observedAt,
            ...(next.recoveryActivity?.evidenceRevision === undefined ? {} : { evidenceRevision: next.recoveryActivity.evidenceRevision })
          } } : { fact: { ...nativeActivity, state: 'unknown' as const,
            source: 'native-hook', run: { ...next.run }, hookReceiptId: receipt.id, observedAt: receipt.observedAt,
            ...(next.recoveryActivity?.evidenceRevision === undefined ? {} : { evidenceRevision: next.recoveryActivity.evidenceRevision }) } }) })
        if (nativeActivity.state === 'unknown') {
          const observation = { run: { ...next.run }, phase: 'binding' as const,
            ...(next.nativeHandle ? { nativeTarget: next.nativeHandle } : {}),
            code: 'AGENT_NATIVE_ACTIVITY_UNAVAILABLE', observedAt: receipt.observedAt,
            message: normalized.currentActivityIssue ?? 'The native activity source changed or lost delivery continuity. Current idle is unconfirmed; the original Session, Run, task results and input remain available. A new confirmed native turn can restore observation.' }
          this.hookIngressObservations.set(next.agentSessionId, observation)
          this.publisher.publish({ type: 'agent-error', agentSessionId: next.agentSessionId,
            code: observation.code, message: observation.message,
            evidence: { source: 'agentmux', run: { ...next.run }, observedAt: receipt.observedAt } })
        } else if (this.hookIngressObservations.get(next.agentSessionId)?.code === 'AGENT_NATIVE_ACTIVITY_UNAVAILABLE') {
          this.hookIngressObservations.delete(next.agentSessionId)
        }
      }
    } else if (updatesSemanticStatus || normalized.childActivity) {
      const previous = this.nativeCurrentActivities.get(next.agentSessionId)
      if (previous?.runId === next.run.runId && previous.fact) {
        if (normalized.lifecycleEvent === 'turn-end' || normalized.semanticState === 'error' || normalized.semanticState === 'blocked') {
          delete previous.fact
        } else if (!normalized.childActivity && (previous.fact.state === 'idle' && retiresNativeIdle || previous.invalidated)) {
          // A new classic activity is independently authoritative; do not resurrect old main work.
          delete previous.fact
        }
      }
    }
    const acceptedReceipt = keepsCurrentReceipt ? next.hookReceipt : receipt
    if (!acceptedReceipt || acceptedReceipt.id !== receipt.id) {
      throw new AgentMuxError('Native Hook receipt was not persisted.', 'HOOK_RECEIPT_INVALID')
    }
    if (nextTurnPhase) this.hookTurnPhases.set(envelope.runId, nextTurnPhase)
    if (normalized.continuityObservationFailure) this.publisher.publish({ type: 'agent-error', agentSessionId: next.agentSessionId,
      ...normalized.continuityObservationFailure, evidence: { source: 'native-hook', run: { ...next.run }, hookReceiptId: acceptedReceipt.id, observedAt: acceptedReceipt.observedAt } })
    if (normalized.continuity && Object.values(next.continuityOperations ?? {}).some(root =>
      root.supervision?.contextEvidence?.hookReceiptId === acceptedReceipt.id || root.supervision?.cancellation?.hookReceiptId === acceptedReceipt.id)) {
      // A fresh verified source may reobserve an exhausted read-only observer, never add retry budget.
      this.recovery.observe(next, true)
    }
    if (witnessTargetMismatch) this.publisher.publish({
      type: 'agent-error', agentSessionId: next.agentSessionId,
      code: 'AGENT_NATIVE_IDENTITY_UNCONFIRMED', message: 'The current process native source differs from the retained conversation target. The target was preserved; confirm the original native Session before continuing it. The current Run and input remain available.',
      evidence: { source: 'agentmux', run: { ...next.run }, observedAt: acceptedReceipt.observedAt }
    })
    else if (normalized.subject?.reason === 'resume-target-mismatch' || normalized.subject?.reason === 'native-session-mismatch') this.publisher.publish({
      type: 'agent-error', agentSessionId: next.agentSessionId, code: 'AGENT_NATIVE_IDENTITY_UNCONFIRMED',
      message: 'This Native Hook did not confirm the stored conversation identity. Its main activity and permission were not applied; the stored target, current Run and input remain available.',
      evidence: { source: 'agentmux', run: { ...next.run }, observedAt: acceptedReceipt.observedAt }
    })
    const evidence = {
      source: 'native-hook' as const,
      observedAt: normalized.status.observedAt,
      run: { ...next.run },
      hookReceiptId: acceptedReceipt.id
    }
    if (next.activityCommit?.latest.id === activityId) await this.flushAgentActivity(next)
    for (const mutation of normalized.timeline) {
      if (outcomeMutations.includes(mutation)) continue
      try {
        if (mutation === toolMutation && batchedTimeline) {
          if ('timelineFailure' in batchedTimeline) throw batchedTimeline.timelineFailure
          if (batchedTimeline.timeline.changed) this.publisher.publishTimeline(batchedTimeline.timeline, evidence, next.hostId)
        } else await this.persistAndPublishTimeline(mutation, evidence, next.hostId, signal)
      }
      catch (error) {
        if (signal.aborted || (error instanceof AgentMuxError &&
          error.code !== 'INVALID_AGENT_TIMELINE_STORE' && error.code !== 'AGENT_TIMELINE_TOO_LARGE')) throw error
        this.publishActivityFailure(next, error, evidence.observedAt)
      }
    }
    // 语义状态的**两个**写入点必须判得一样（同 endedRuns 那道闸的教训）：只挡落盘、不挡发事件，UI 上
    // 那个 Agent 照旧被点亮成 working，而磁盘是对的；只挡发事件、不挡落盘，本次 UI 是对的而下次冷启动
    // 读回磁盘上那条 working 继续撒谎。回执、时间轴、用量都已在上面照常落——挡的只是「所以它正在干活」
    // 这个推论。
    if (updatesSemanticStatus && !interactionAlreadyEnded) this.publisher.publishHook(next, normalized, acceptedReceipt)
    if (normalized.interaction && !retainedInteractionEnd(next, normalized.interaction)) {
      const requests = next.pendingInteraction ? [next.pendingInteraction.request, ...(next.pendingInteraction.additionalRequests ?? [])] : []
      const request = requests.find(request => request.id === normalized.interaction!.id) ??
        requests.find(request => sameNativeCall(request, normalized.interaction!))
      if (!request) {
        throw new AgentMuxError(
          'Native Agent interaction was not persisted.',
          'AGENT_INTERACTION_STATE_INVALID'
        )
      }
      this.publisher.publishInteraction(request)
    }
    this.publishSession(next)

    if (nextTurnPhase === 'in-turn' && session.terminalPromptReadiness?.source === 'native-stop') {
      this.promptSubmission.cancelReadiness(session.agentSessionId)
    }
    // Physical readiness observation is optional; its owner checks cursor and consumption.
    if (
      normalized.lifecycleEvent === 'turn-end' &&
      next.terminalPromptReadiness &&
      next.terminalPromptReadiness.readyThroughByte === undefined
    ) {
      this.promptSubmission.observeReadiness(next, next.terminalPromptReadiness)
    }
    // This receipt's required durable work and prompt handling have completed. Native
    // status observation continues under its own owner; it cannot change this ACK.
    void this.ensureNativeStatusObservation(next).catch(error => this.publishNativeStatusFailure(next, error))
  }

  private async updateNativeHandle(
    agentSessionId: string,
    handle: AgentNativeSessionHandle,
    expectedRun: AgentMuxRunRef,
    signal: AbortSignal
  ): Promise<void> {
    const next = await this.registry.update(
      agentSessionId,
      expectedRun,
      (current) => {
        const retained = current.nativeHandle
        if (handle.kind === 'provider' && retained?.kind === 'provider' && retained.providerId === handle.providerId &&
            retained.sessionId === handle.sessionId && retained.transcriptPath !== undefined && handle.transcriptPath === undefined) return current
        return { ...current, nativeHandle: handle, updatedAt: Date.now() }
      },
      signal
    )
    this.publishSession(next)

    await this.ensureNativeStatusObservation(next)
  }

  private publishActivityFailure(session: AgentMuxStoredAgentSession, error: unknown, observedAt: number): void {
    this.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
      code: 'AGENT_WORK_HISTORY_PERSIST_FAILED',
      message: `Work history is incomplete; accepted Agent state remains available. Retry on the next state transition: ${error instanceof Error ? error.message : String(error)}`,
      evidence: { source: 'agentmux', run: { ...session.run }, observedAt } })
  }

  /** Best-effort projection; the durable accepted identity/time already belongs to the Session. */
  private async flushAgentActivity(session: AgentMuxStoredAgentSession): Promise<void> {
    const commit = session.activityCommit
    if (!commit) return
    const observations: AgentActivityObservation[] = [
      ...(commit.pending ? [commit.pending] : []), ...(!commit.latestCommitted ? [commit.latest] : [])
    ]
    for (const observation of observations) {
      try {
        await this.persistAndPublishTimeline({ type: 'append', agentSessionId: session.agentSessionId,
          item: agentActivityTimelineItem(session.agentSessionId, observation) },
          { source: observation.source, observedAt: observation.createdAt, run: { ...observation.activityState.run } }, session.hostId)
        const active = this.registry.findByRun(session.run)
        if (active?.agentSessionId !== session.agentSessionId) continue
        await this.updateExactAgentSession(session.agentSessionId, session.run, current => {
          if (!current.activityCommit) return current
          const next = { ...current.activityCommit }
          if (next.pending?.id === observation.id) delete next.pending
          if (next.latest.id === observation.id) next.latestCommitted = true
          return { ...current, activityCommit: next }
        })
      } catch (error) {
        this.publishActivityFailure(session, error, observation.createdAt)
        return
      }
    }
  }

  private async persistActivityBoundary(
    session: AgentMuxStoredAgentSession,
    boundary: Extract<AgentActivityState, { boundary: string }>['boundary'], observedAt: number
  ): Promise<void> {
    try {
      const next = await this.updateExactAgentSession(session.agentSessionId, session.run, current => {
        const latest = current.activityCommit?.latest.activityState
        if (latest?.run.runId === session.run.runId && 'boundary' in latest && latest.boundary === boundary) return current
        return { ...current, updatedAt: Math.max(current.updatedAt, observedAt),
          activityCommit: advanceAgentActivityCommit(current.activityCommit, {
            id: JSON.stringify(['activity-state', boundary === 'history-gap' ? 'agentmux' : 'run-process', session.run.runId, mintObjectId()]),
            source: boundary === 'history-gap' ? 'agentmux' : 'run-process', createdAt: observedAt, activityState: { run: { ...session.run }, boundary }
          }) }
      })
      await this.flushAgentActivity(next)
    } catch (error) { this.publishActivityFailure(session, error, observedAt) }
  }

  private async persistAndPublishTimeline(
    mutation: AgentTimelineMutation,
    evidence: Parameters<AgentMuxClientEventPublisher['publishTimeline']>[1],
    sourceHostId: string,
    signal?: AbortSignal
  ): Promise<void> {
    const commit = await this.store.applyTimelineMutation(mutation, signal)
    if (commit.changed) this.publisher.publishTimeline(commit, evidence, sourceHostId)
  }

  private requireConnected(): void {
    if (!this.connected || !this.kernel.isConnected()) {
      throw new AgentMuxError('AgentMux client is not connected.', 'CTXMUX_DISCONNECTED')
    }
  }

  private assertConnectionEpoch(epoch: number): void {
    if (epoch !== this.connectionEpoch) {
      throw new AgentMuxError('AgentMux client connection was cancelled.', 'CTXMUX_DISCONNECTED')
    }
  }

  private acceptKernelEvent(event: CtxmuxAdapterEvent): void {
    if (event.type === 'endpoint-unconfirmed') {
      this.observeRuntimeEndpoint(this.connectionEpoch, event)
      return
    }
    const agentSession = this.registry.findByRun(runRef(event.runId))
    if (event.type === 'attachment-state') {
      const observation = { type: 'attachment-state' as const, run: runRef(event.runId),
        afterByte: event.afterByte, ...(agentSession ? { agentSessionId: agentSession.agentSessionId } : {}),
        evidence: { source: 'run-process' as const, observedAt: Date.now(), run: runRef(event.runId) } }
      this.publisher.publish(event.state === 'unavailable' ? { ...observation, state: 'unavailable', diagnostic: {
        code: event.error.code,
        message: `${event.error.message} Live output observation stopped; current Run termination is unconfirmed. Refresh this output observation; the original Run and input operation are retained.`
      } } : { ...observation, state: 'restored' })
      return
    }
    if (event.type === 'service') {
      this.publisher.publishRunService(runRef(event.runId), event.nativeService, event.observedAt, agentSession?.agentSessionId)
      return
    }
    if (event.type === 'data') {
      const projected: AgentMuxRunDataEvent = {
        type: 'data',
        runId: event.runId,
        startByte: event.startByte,
        endByte: event.endByte,
        dataBytes: event.dataBytes,
        data: event.data
      }
      this.publisher.publishRunEvent(projected, agentSession)
      return
    }
    if (event.type === 'gap') {
      const ownsAttachment = this.kernel.hasAttachment(event.runId)
      this.publisher.publish({
        type: 'agent-error',
        ...(agentSession ? { agentSessionId: agentSession.agentSessionId } : {}),
        code: 'OUTPUT_GAP',
        message: 'This Attachment did not receive a continuous output stream.',
        evidence: {
          source: 'terminal-output',
          observedAt: Date.now(),
          run: runRef(event.runId),
          outputGap: {
            kind: 'live-stream',
            latestOutputBytes: event.latestOutputBytes,
            publishedThroughByte: ownsAttachment ? this.kernel.continuationByte(event.runId) : null,
            representation: ownsAttachment ? this.kernel.continuationView(event.runId) : null,
            causes: event.causes,
            observation: event.observation
          }
        }
      })
      return
    }
    if (event.type === 'resized') {
      this.publisher.publish({
        type: 'terminal-resized',
        ...(agentSession ? { agentSessionId: agentSession.agentSessionId } : {}),
        run: runRef(event.runId),
        cols: event.cols,
        rows: event.rows,
        throughByte: event.throughByte,
        resizeRevision: event.resizeRevision
      })
      return
    }
    if (agentSession) this.nativeCurrentActivities.delete(agentSession.agentSessionId)
    // 退出时把停止意图（我们记的）与观察到的 code/signal（内核报的）合成诚实的 exitReason。意图是一次性的：
    // 一个 runId 只退出一次，读完即删，绝不留驻。非 exited 的终结（interrupted）不参与本分类。
    const stopRequested = this.stopRequestedRuns.delete(event.runId)
    const exitReason = event.state.type === 'exited'
      ? classifyRunExit({
          stopRequested,
          exitCode: event.state.code,
          ...(event.state.signal === null ? {} : { exitSignal: event.state.signal })
        })
      : undefined
    // 这个 run 的进程终结了 —— 连同刚分类出的原因一起记下来。这一条记录承两件事：此后它的 hook 一律
    // 拒收（见 acceptHookEvent），以及 snapshot 重投影时还能说出「它为什么没了」。必须记在分类**之后**：
    // 意图已经在上一行被读走并删掉，事后再没有第二次机会算出这个答案。
    this.endedRuns.set(event.runId, { exitReason, endedAt: event.observedAt })
    this.releaseEndedRunHook(runRef(event.runId), agentSession)
    if (agentSession) {
      const frontendWatch = this.terminalFrontendWatches.get(agentSession.agentSessionId)
      if (frontendWatch && JSON.parse(frontendWatch.key)[0] === event.runId) { frontendWatch.controller.abort(); this.terminalFrontendWatches.delete(agentSession.agentSessionId) }
      const watch = this.nativeStatusWatches.get(agentSession.agentSessionId)
      if (watch && JSON.parse(watch.key)[0] === event.runId) {
        this.nativeStatusWatches.delete(agentSession.agentSessionId)
        watch.controller.abort(); watch.observer?.dispose()
      }
      const configurationWatch = this.nativeConfigurationWatches.get(agentSession.agentSessionId)
      if (configurationWatch?.runId === event.runId) {
        this.nativeConfigurationWatches.delete(agentSession.agentSessionId)
        configurationWatch.controller.abort(); configurationWatch.observer?.dispose()
      }
      this.invalidateEndedRunReadiness(agentSession, runRef(event.runId))
      this.recovery.wake(agentSession.agentSessionId)
      if (event.state.type !== 'running') void this.persistActivityBoundary(agentSession, event.state.type, event.observedAt)
    }
    this.publisher.publish({
      type: 'process-state',
      ...(agentSession ? { agentSessionId: agentSession.agentSessionId } : {}),
      run: runRef(event.runId),
      state: event.state.type,
      pid: this.runPids.get(event.runId) ?? null,
      ...(event.state.type === 'exited'
        ? {
            exitCode: event.state.code,
            ...(event.state.signal === null ? {} : { exitSignal: event.state.signal }),
            ...(exitReason ? { exitReason } : {})
          }
        : event.state.type === 'interrupted'
          ? { interruptionReason: event.state.reason }
          : {}),
      evidence: {
        source: 'run-process',
        observedAt: event.observedAt,
        run: runRef(event.runId)
      }
    })
  }

}

/** Stable original codes only; arbitrary error text never enters diagnostic metadata. */
function readingDiagnosticFailureReason(error: unknown): ReadingDiagnosticReason {
  let code: unknown
  try { const own = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code') : undefined; code = own && 'value' in own ? own.value : undefined } catch { return 'unknown' }
  switch (code) {
    case 'AGENT_SESSION_HISTORY_CANCELLED': case 'CONTROL_CANCELLED': return 'cancelled'
    case 'AGENT_SESSION_HISTORY_SOURCE_CHANGED': return 'source-changed'
    case 'AGENT_SESSION_HISTORY_OBSERVATION_TIMEOUT': case 'AGENT_SESSION_HISTORY_TIMEOUT': return 'deadline'
    case 'AGENT_SESSION_HISTORY_BUDGET': case 'AGENT_CONVERSATION_WINDOW_FULL': return 'budget'
    case 'CONTROL_PROTOCOL_ERROR': return 'protocol'
    case 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE': case 'AGENT_SESSION_HISTORY_OBSERVATION_UNSUPPORTED': return 'source-unavailable'
    default: return 'unknown'
  }
}

export { terminalEnvironment } from './agent-runtime-helpers.js'

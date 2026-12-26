import type { MountedTerminalProposal } from '@agentmux/core'
import { inspectReviewedProjectTerminal, openProjectTerminal, openReviewedProjectTerminal } from './project-terminal.js'
import { openProjectTerminalSurface } from './project-terminal-surface.js'
import { remoteHostView, remoteRelayHostViews } from './remote-host-view.js'
import { runtimeReadInterrupted, selectRuntimeRead } from '@agentmux/core/observation-read'
import { connectHostedHistoryReader } from '@agentmux/core/hosted'
import { openNativeDeviceConnection } from '@agentmux/host/native-paired-routes'
import { type SavedDeviceRoute, MeshSpaceConnections, readMeshSpaceSource } from './mesh-space-connections.js'
import type { AgentMuxAgentSession } from '@agentmux/core'
import { parseTerminalAttachmentRequest } from '@agentmux/core/terminal-continuation'
import type { DesktopContinuityControlResult, TerminalSessionSnapshot } from '../shared/contracts'
import { projectContinuityOperation, projectDesktopRecoverySession, projectDesktopReplay, readDesktopReplay, projectDesktopRuntimeEvent, projectSessionContinuity } from './session-continuity-display'
import { agentTimelineAppendPreview } from '@agentmux/core/timeline'
import { parseFocusTaskReference } from '@agentmux/core/focus-control'
import { createSpaceMemberSurface } from './space-member-surface.js'
import { connectSpaceMember, type SpaceMemberClient } from '@agentmux/core/space-member-client'
import { parseSpaceMemberTarget } from '@agentmux/core/space-member-codec'
import { readSpacePathStyle } from './space-path-style.js'
import { readSpaceSnapshot, observeSpace, type AgentMuxRpcClient } from '@agentmux/core'
import type { OriginalFolderSpace, SpaceMountSourceTarget, SpaceMountTarget, SpaceMountResources, SpaceMountWatch, SpaceMountEvent } from '../shared/space-mount.js'
import type { LinkedMoteAddress } from '../shared/linked-mote.js'
import { readLinkedMoteSource } from './linked-mote-source.js'
import { parseMoteAvatarWriteResult } from '@agentmux/core/mote-avatar-write'
import { directoryIdentity } from '@agentmux/core/space-identity'
import { originalFolderSpaces, SOURCE_AGENT_LOCATIONS_UNSUPPORTED, sourceAgentLocations, sourcePositionKey, type SpaceMountMethods } from '../shared/space-mount.js'
import { SOURCE_FILES_METHODS, type SourceFilesMethod, type SourceFilesResult, type SourceFilesSelection } from '../shared/source-files.js'
import { resolveSourceFiles } from './source-files.js'
import { originalExecutionBindingId } from './execution-binding-reference'
import { callDesktopHostRoute } from './host-routes-client'
import type { DesktopHostRouteMethod, DesktopHostRouteTarget } from '../shared/host-routes'
import { configuredAgentFallbackLabel as agentFallbackLabel, workspacePresentationLabel as workspaceLabel } from '@agentmux/host/presentation-configuration'
import { mintObjectId } from '@agentmux/core/object-id'
import { AgentProviderRegistry, executorConfigurationRevision, executorLaunchConfiguration, loadAgentSessionMetadata, parseCreationContinueParams, parseCreationContinueResult,
  prepareProcessEnvironmentFromLoginShell, probeExecutorAvailability, type AgentMuxCreationContinueParams } from '@agentmux/core'
import { executorEnvironmentRevision } from '../shared/executor-probe-context.js'
import { isTerminalMouseReportPayload, readInputObservation, type InputObservationReference, type InputPerformanceSender, type InputPerformanceHandle } from '@agentmux/core/control'
import { MainPerformanceDiagnostics } from './performance-diagnostics.js'
import {
  profileAgentContext,
  SCRATCH_WORKSPACE_ID,
  scratchTopicIdFromWorkspacePath,
  workspaceOwnsSessionPath
} from '@agentmux/host/mote-model'
import type { ToolkitCreationTarget, ToolkitRunPort } from './toolkit-run-port.js'

import { isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'
import { AgentMuxError, readRoutedInputMailbox, createInputPerformanceRecorder, hostedCarrierPerformance, parseAgentNativeResumeSource, hostAgentCreationIntent, type AgentMuxHostAgentCreateInput, type AgentExecutionBindingService, agentPromptPredecessor, agentPromptNotApplied, validateAgentPromptCondition, validateAgentPromptInputBinding, type AgentPromptCondition, type AgentPromptInputBinding, type AgentInputSubmissionReceipt, type AgentPromptExecution, type AgentMessageChannel, type AgentSessionQuestionReplyReceipt, type AgentMuxRpcCallContext, type AgentMuxNativeSessionConfirmationInput, type AgentMuxNativeSessionConfirmation, runtimeStorageUsage, agentInteractionResponseUnavailableReason, agentInteractionActiveRequest, type AgentCapabilities, type AgentCatalogEntry, type AgentExecutorId, type AgentProviderId, type AgentSessionHistoryPage, type AgentMuxSshHostedClient, type AgentSessionHistoryResourceRequest, type AgentSessionHistoryResourceReadResult, type AgentSessionHistoryObservation, type AgentSessionHistoryObservationHandle, type AgentMuxClientEvent, type AgentMuxInteractionResponse, type AgentMuxAgentSessionStore, type AgentMuxRun, type AgentMuxRunInputData, type AgentMuxAgentWriteInput, type AgentMuxAgentStopReceipt, type AgentMuxRuntimeSubject, type AgentMuxRuntimeSubjectTarget, type ExecutionHost } from '@agentmux/core'
import { type AgentMuxAgentResumeInput } from '@agentmux/core/agent-session-recovery'
import { agentPromptSubmissionOutcome, type MoteDialogueInputReference } from '@agentmux/core/mote-dialogue'
import { callOriginalDesktopHost, subscribeOriginalDesktopHost } from './desktop-host.js'
import { parseHostConfigurations, sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
import type { AgentMuxRpcMethod, AgentMuxRpcParams, AgentMuxRpcResult, AgentMuxRpcSubscriptionOptions, AgentMuxRpcSubscription } from '@agentmux/core'
import { createNameControlClient } from '@agentmux/core/name-control-client'
import type { NameControlParams } from '@agentmux/core/name-control'
import type { ConnectionMethod } from '@agentmux/core/connections'
import type { MoteConnectionMethod } from '@agentmux/core/mote-connections'
import type { MoteChatMethod } from '@agentmux/core/mote-chat'

export type ConnectionHostMethod = ConnectionMethod | MoteConnectionMethod | MoteChatMethod | 'space.mote.preferences.read' | 'space.mote.preferences.save'
import type { ConnectionHostingTarget } from '../shared/contracts.js'
import type { NodeOwnerTarget, NodeOwnerMethod } from '../shared/node-publishing.js'
import type { DesktopRuntimeClient as AgentMuxClient, DesktopRuntimeConnector } from './desktop-host.js'
// 进程事实的投影走那个 node-free 子路径，与 renderer 侧的实时路径**同一个**实现。走子路径而不是包根，
// 是为了让两侧 import 的是同一个模块——包根那条链拖 node:crypto，renderer 引不动。
import { projectRunProcessStatus, runExitFacts } from '@agentmux/core/run-status'
import { isAgentActivityStatusSource, currentAgentSemanticStatus } from '@agentmux/core/agent-status'
import type { WebContents } from 'electron'
import type {
  ExecutorDetection,
  AgentLaunchResult,
  AgentLaunchInput,
  NativeAgentSessionsInput,
  NativeAgentSessionsResult,
  NativeAgentHistoryInput,
  NativeAgentHistoryResult,
  NativeAgentHistoryResourceInput,
  NativeAgentHistoryResourceResult,
  AgentSessionControl,
  AgentInputTarget,
  SpaceMemberAgentInputTarget,
  AgentWorkPlacement,
  SessionHistoryDescriptor,
  AgentSessionRecoveryCandidate,
  AppConfig,
  HostConfig,
  RuntimeEvent,
  RuntimeSnapshot,
  SessionNameObservation,
  HostTransportSnapshot,
  RuntimeEndpointWarning,
  ProviderCatalogObservation,
  SessionAttachResult,
  SessionReplayResult,
  SessionControl,
  SessionRecoveryRequest,
  SessionRecoveryResult,
  SessionSnapshot,
  SessionHistoryPageOptions,
  SessionHistoryReference,
  SessionTimelineObservation,
  SessionHistorySourcesObservation,
  SessionHistorySourcesRequest,
  SessionQuestionReplyInput,
  TerminalLaunchInput
} from '../shared/contracts.js'
import { RUNTIME_CONNECTION_STEP, CONNECTION_OBSERVATION_SOURCE_STEP, CONTROL_ENDPOINT_PUBLICATION_STEP, RUNTIME_BINDING_SAVE_STEP, RUNTIME_MEMBERSHIP_READ_STEP, SAVED_TERMINAL_READ_STEP, ORIGINAL_FILE_HOST_CHANGED, retainedTaskTimes, runInterruptionFact, SESSION_EVENT_CHANNEL, terminalEventRunId } from '../shared/contracts.js'
import { projectStorageRecoveryRead, type DesktopStorageRecoveryRead, type DesktopStorageRetentionApi } from '../shared/storage-recovery.js'
import { projectNativeSourceFacts } from '../shared/agent-native-source.js'
import {
  scanTerminalOscColorQueries,
  type TerminalOscColorQueryReplyColors
} from '../shared/terminal-osc-color-query.js'
import { createExecutionHost } from './host-factory.js'
import { ScratchTopics, type PreparedScratchAgentTopic } from './scratch-topics.js'
import { ProcessResourceSampler } from './process-resource-sampler.js'
import type { RuntimeUsage } from '../shared/process-usage.js'
import { humanizePromptDeliveryError } from './prompt-readiness-diagnostics.js'

type RuntimeHost = {
  executionHost: ExecutionHost
  client: AgentMuxClient
  config: HostConfig
  unsubscribe: () => void
  historyObservationDisposers: Set<() => void | Promise<void>>
  activeOperations: number
  operationRevision: number
}

const desktopTemplateProviders = new AgentProviderRegistry()

/** Provider declarations usable in the Desktop template editor, without observing a Host. */
export function desktopTemplateProviderCatalog(): AgentCatalogEntry[] {
  return desktopTemplateProviders.catalog()
}

function usesDesktopExecutorTemplate(host: HostConfig, session: { creation?: { executorRevision?: string; executorInvocationDigest?: string } }): boolean {
  return host.kind !== 'ssh' && session.creation?.executorRevision === undefined && session.creation?.executorInvocationDigest === undefined
}

type PreparedRuntimeHost = {
  id: string
  executionHost: ExecutionHost
  client: AgentMuxClient
  config: HostConfig
  warning?: RuntimeEndpointWarning
}

type SessionAttachmentOwner = {
  control: SessionControl
  controlIdentity: string
  attachmentIds: Set<string>
  unavailable?: boolean
  refresh?: SessionAttachmentRefresh
}

type SessionAttachmentRefresh = { afterByte: number; attachment?: ReturnType<AgentMuxClient['refreshRunAttachment']> }

type SessionAttachmentLease = {
  key: string
  webContentsId: number
}

export type RuntimePreparation = {
  hosts: PreparedRuntimeHost[]
  removedHostIds: string[]
  hostSignatures: Map<string, string>
  reservedHostIds: string[]
  runtimeBindings?: Map<string, string>
  configs?: HostConfig[]
  routeUpdates?: {
    config: HostConfig & { kind: 'ssh'; runtimeId: string }
    client: AgentMuxSshHostedClient
    expectedSignature: string
    candidate?: Awaited<ReturnType<AgentMuxSshHostedClient['prepareRoute']>>
    executionHost?: ExecutionHost
  }[]
  launcherUpdates?: {
    config: HostConfig & { kind: 'ssh'; runtimeId: string }
    client: AgentMuxSshHostedClient
    expectedSignature: string
  }[]
}

function runtimeOwner(client: AgentMuxClient) {
  return 'runtimeOwnerIdentity' in client ? client.runtimeOwnerIdentity() : null
}

function sameHistoryOwner(client: AgentMuxClient, original: ReturnType<typeof runtimeOwner>) {
  if (!original) return true
  const current = runtimeOwner(client)
  return current?.runtimeId === original.runtimeId && current?.ownerInstanceId === original.ownerInstanceId &&
    (original.availability !== 'connected' || current?.availability === 'connected')
}

/** This synchronous metadata getter performs no connection or Runtime observation. */
function hostTransportSnapshot(client: AgentMuxClient): HostTransportSnapshot | null {
  try {
    const observation = client.remoteTransportObservation?.()
    if (!observation) return null
    const runtimeId = runtimeOwner(client)?.runtimeId
    return runtimeId ? { ...observation, runtimeId } : observation
  } catch { return null } // Only this optional observation is unknown; the original client remains available.
}

function isSshHostedClient(client: AgentMuxClient): client is AgentMuxSshHostedClient {
  return 'setRemoteCommand' in client && typeof client.setRemoteCommand === 'function'
}

function endpointWarning(hostId: string, step: string, error: unknown): RuntimeEndpointWarning {
  return {
    hostId, step, availability: 'unverified',
    code: error instanceof AgentMuxError ? error.code : 'RUNTIME_UNAVAILABLE',
    message: error instanceof Error ? error.message : String(error),
    recovery: 'Restore this endpoint connection and retry. Keep its original Session and work surface; inspect an unconfirmed operation before sending it again.'
  }
}

function observationWarning(hostId: string, step: string, error: unknown, connected: boolean): RuntimeEndpointWarning {
  return { ...endpointWarning(hostId, step, error), scope: 'observation', availability: connected ? 'connected' : 'unverified',
    recovery: 'Retry this observation on its original Host. Keep its original Sessions and work surface; no execution is replayed.' }
}

function hostSignature({ label: _label, ...host }: HostConfig): string {
  if (host.kind === 'ssh') {
    const { runtimeId: _runtimeId, transport, tailcat, ...route } = host
    return JSON.stringify({ ...route, ...(transport === 'tailcat' || transport === 'ssh-tailcat' ? { transport, tailcat } : {}) })
  }
  const { tailcat: _tailcat, ...execution } = host
  return JSON.stringify(execution)
}

function signatures(config: AppConfig): Map<string, string> {
  return new Map(config.hosts.map(host => [host.id, hostSignature(host)]))
}

function terminalInputKey(hostId: string, runId: string): string {
  return JSON.stringify([hostId, runId])
}

function requireSessionExecutor(
  config: AppConfig,
  session: { executorId: AgentExecutorId; providerId: AgentProviderId }
): AppConfig['executors'][AgentExecutorId] {
  const executor = Object.hasOwn(config.executors, session.executorId) ? config.executors[session.executorId] : undefined
  if (!executor) throw new Error(`Missing Agent Executor configuration: ${session.executorId}`)
  if (executor.providerId !== session.providerId) {
    throw new Error(
      `Agent Executor ${session.executorId} is bound to Provider ${executor.providerId}, ` +
      `but this Session uses Provider ${session.providerId}. Create a new Executor instead of changing its Provider.`
    )
  }
  return executor
}

function sessionAttachmentKey(control: SessionControl): string {
  return terminalInputKey(control.hostId, control.run.runId)
}

function sessionControlIdentity(control: SessionControl): string {
  return JSON.stringify([
    control.kind,
    control.hostId,
    control.kind === 'agent' ? control.agentSessionId : control.runId,
    control.run.runId
  ])
}

function sessionAttachmentHostId(key: string): string {
  const value = JSON.parse(key) as unknown
  if (!Array.isArray(value) || typeof value[0] !== 'string') {
    throw new Error('Invalid internal Session Attachment key.')
  }
  return value[0]
}

/**
 * 从一个 client 的 Provider registry 取能力声明——快照里每一处 `capabilities` 的唯一来源。
 *
 * 为什么是这个具名函数、而不是让每个调用方自己写那句 `client.providers.get(id).catalog.capabilities`：
 * 那句查询此前在三个地方各抄一份（两个 `projectSession` 调用点，加 `recoveryCandidates` 自己那一处）。
 * 手抄的查询会漂移（一处改成读别的字段、一处忘了改），而"能力声明从 Provider 自己的 catalog 来"是
 * **一条规则**，只该有一个取值点。registry 的 `get` 对未知 id 抛 `UNKNOWN_PROVIDER`，所以取不到能力时
 * 是响亮失败，不会退化成一份"什么都不支持"的假声明。
 */
function providerCapabilitiesFrom(
  client: AgentMuxClient
): (providerId: AgentProviderId) => AgentCapabilities {
  return (providerId) => client.providers.get(providerId).catalog.capabilities
}

type WorkPlacementProjection = (agentHostId: string, binding: import('@agentmux/core').AgentMuxAgentSession['toolExecution']) => { workPlacement?: AgentWorkPlacement }

function projectSession(subject: Extract<AgentMuxRuntimeSubject, { kind: 'terminal' }>, config: AppConfig,
  capabilitiesFor: undefined, workPlacementFor: WorkPlacementProjection): Extract<SessionSnapshot, { kind: 'terminal' }>
function projectSession(subject: AgentMuxRuntimeSubject, config: AppConfig,
  capabilitiesFor: (providerId: AgentProviderId) => AgentCapabilities, workPlacementFor: WorkPlacementProjection): SessionSnapshot
function projectSession(subject: AgentMuxRuntimeSubject, config: AppConfig,
  capabilitiesFor: undefined, workPlacementFor: WorkPlacementProjection): TerminalSessionSnapshot
function projectSession(
  subject: AgentMuxRuntimeSubject,
  config: AppConfig,
  // Full semantic snapshots require original Provider declarations. An exact
  // terminal attachment projects only its existing Session and Run facts.
  capabilitiesFor: ((providerId: AgentProviderId) => AgentCapabilities) | undefined,
  workPlacementFor: WorkPlacementProjection
): SessionSnapshot | TerminalSessionSnapshot {
  const run = subject.run
  const observedAt = run.observedAt
  // 「进程事实 → 界面那一行状态」只有一个答案，走 Core 的共享投影。这里只负责把快照的字段形状取出来。
  // 曾经这段是本地手写的：于是它带 `signal SIGSEGV` 的 detail 而实时路径（session-state 收
  // process-state 事件那处）整段没有，同一个崩掉的 Agent 在场时看不到信号、reload 之后反而看到了。
  //
  // 三条退出事实走 runExitFacts 而不是在这里逐条 spread：那三行此前在两条路径上各抄一份，于是漏抄
  // 一行没有任何东西会红——`exitSignal` 和 `exitReason` 各自独立地漏过一次。本地只保留快照形状独有的
  // 部分（source 在这条路上恒为 'run-process'，因为快照本身就是进程台账）。
  const processStatus = projectRunProcessStatus({
    state: run.state,
    source: 'run-process',
    observedAt,
    ...runExitFacts(run)
  })
  if (subject.kind === 'agent') {
    // 「哪些来源的状态压得过裸进程投影」这条判据走 Core 的共享谓词，而不是在这里写「字段在场就保留」。
    // 在场判定与实时路径（session-state.ts）的来源白名单今天等价，纯属巧合——`semanticStatus` 的唯二
    // 写入方恰好就是那两个活动来源。新增第三个活动来源时，在场判定会自动接纳，而那边的白名单会把它
    // 覆盖成裸 running：同一个 Agent 在场看 running、reload 看 waiting，且两侧都不会红（实测把这里
    // 收窄成只认 native-hook，93 条全绿）。两侧现在同判一次，新增来源只需在 Core 那张表里表态一次。
    const semanticFacts = subject.agentSession.semanticStatus
    const semantic = currentAgentSemanticStatus(semanticFacts, subject.agentSession)
    const pending = subject.agentSession.pendingInteraction
    const activeRequest = agentInteractionActiveRequest(pending)
    const unavailableReason = pending ? agentInteractionResponseUnavailableReason(pending) : undefined
    const status = run.state === 'running' && semantic && isAgentActivityStatusSource(semantic.source)
      ? structuredClone(semantic)
      : processStatus
    return {
      id: subject.agentSession.agentSessionId,
      kind: 'agent',
      providerId: subject.providerId,
      executorId: subject.executorId,
      ...projectNativeSourceFacts(subject.agentSession),
      ...retainedTaskTimes(subject.agentSession),
      ...(subject.agentSession.toolExecution ? { toolExecution: structuredClone(subject.agentSession.toolExecution) } : {}),
      ...workPlacementFor(subject.hostId, subject.agentSession.toolExecution),
      ...(subject.agentSession.hookIngressObservation
        ? { hookIngressObservation: structuredClone(subject.agentSession.hookIngressObservation) }
        : {}),
      ...(subject.agentSession.hookDeliveryObservation
        ? { hookDeliveryObservation: structuredClone(subject.agentSession.hookDeliveryObservation) }
        : {}),
      ...(subject.agentSession.nativeHandle
        ? { nativeSessionId: subject.agentSession.nativeHandle.sessionId }
        : {}),
      ...(capabilitiesFor ? { capabilities: capabilitiesFor(subject.providerId) } : {}),
      ...(semanticFacts ? { semanticStatus: structuredClone(semanticFacts) } : {}),
      ...(subject.agentSession.retainedTaskIdle ? { retainedTaskIdle: true as const } : {}),
      ...(subject.agentSession.mainSessionActivity ? { mainSessionActivity: structuredClone(subject.agentSession.mainSessionActivity) } : {}),
      ...(subject.agentSession.currentActivity ? { currentActivity: structuredClone(subject.agentSession.currentActivity) } : {}),
      ...(subject.agentSession.nativeSubagents ? { nativeSubagents: structuredClone(subject.agentSession.nativeSubagents) } : {}),
      ...(subject.agentSession.terminalFrontend ? { terminalFrontend: structuredClone(subject.agentSession.terminalFrontend) } : {}),
      ...structuredClone(projectSessionContinuity(subject.agentSession)),
      hostId: subject.hostId,
      workspacePath: subject.workspacePath,
      label: agentFallbackLabel(config, subject),
      createdAt: subject.agentSession.createdAt,
      updatedAt: Math.max(subject.agentSession.updatedAt, observedAt),
      agentSessionUpdatedAt: subject.agentSession.updatedAt,
      // The posture the create fixed at spawn. Projected as ids only: a surface resolves them against
      // the Provider's own catalog declaration for labels, so the argv stays in Core. Absent when the
      // create narrowed nothing, which a surface must show as "no scope declared" rather than a guess.
      ...(subject.agentSession.launchOptions
        ? { launchOptions: subject.agentSession.launchOptions }
        : {}),
      ...(subject.agentSession.terminalCapability
        ? { terminalCapability: structuredClone(subject.agentSession.terminalCapability) }
        : {}),
      ...(subject.agentSession.terminalPromptDelivery
        ? { terminalPromptDelivery: structuredClone(subject.agentSession.terminalPromptDelivery) }
        : {}),
      ...(subject.agentSession.creation ? { creation: structuredClone(subject.agentSession.creation) } : {}),
      ...(subject.agentSession.forkedFrom ? { forkedFrom: structuredClone(subject.agentSession.forkedFrom) } : {}),
      ...(subject.agentSession.inputEpoch === undefined ? {} : { inputEpoch: subject.agentSession.inputEpoch }),
      promptSubmissionPredecessor: agentPromptPredecessor(subject.agentSession),
      promptInputNotApplied: agentPromptNotApplied(subject.agentSession),
      ...(subject.agentSession.terminalOutputChannel
        ? { terminalOutputChannel: structuredClone(subject.agentSession.terminalOutputChannel) }
        : {}),
      processState: run.state,
      ...runInterruptionFact(run),
      status,
      ...(subject.agentSession.structuredPromptInput ? { structuredPromptInput: true as const } : {}),
      ...(subject.agentSession.nativeTurnModel ? { nativeTurnModel: { ...subject.agentSession.nativeTurnModel } } : {}),
      ...(subject.agentSession.nativeConfiguration ? { nativeConfiguration: structuredClone(subject.agentSession.nativeConfiguration) } : {}),
      ...(subject.agentSession.nativeInformation ? { nativeInformation: structuredClone(subject.agentSession.nativeInformation) } : {}),
      ...(subject.agentSession.contextWindowUsage ? { contextWindowUsage: { ...subject.agentSession.contextWindowUsage } } : {}),
      ...(activeRequest ? { pendingInteraction: structuredClone(activeRequest) } : {}),
      ...(pending?.response && activeRequest?.id !== pending.request.id ? { completedInteractionResponse: {
        requestId: pending.request.id, operationId: pending.response.operationId, acknowledged: pending.response.acknowledged
      } } : {}),
      ...(unavailableReason ? { interactionResponseUnavailableReason: unavailableReason } : {}),
      // 最近一 turn 的真实原生用量，随收尾事件的 hook 回执落在会话上。缺席就不投影，UI 据此显示
      // "此 Provider 不报 token 用量"或"还没有一 turn 的用量"，绝不落成 0。
      ...(subject.agentSession.turnUsage
        ? { turnUsage: structuredClone(subject.agentSession.turnUsage) }
        : {}),
      latestOutputBytes: run.latestOutputBytes,
      nativeService: run.nativeService,
      control: {
        kind: 'agent',
        hostId: subject.hostId,
        agentSessionId: subject.agentSession.agentSessionId,
        run: { ...subject.agentSession.run }
      }
    }
  }
  return {
    id: run.runId,
    kind: 'terminal',
    providerId: null,
    hostId: subject.hostId,
    workspacePath: subject.workspacePath,
    label: `Terminal · ${workspaceLabel(config, subject.hostId, subject.workspacePath)}`,
    createdAt: run.observedAt,
    updatedAt: observedAt,
    processState: run.state,
    ...runInterruptionFact(run),
    status: processStatus,
    latestOutputBytes: run.latestOutputBytes,
    nativeService: run.nativeService,
    control: {
      kind: 'terminal',
      hostId: subject.hostId,
      runId: run.runId,
      run: { runId: run.runId }
    }
  }
}

async function disposePrepared(hosts: readonly (PreparedRuntimeHost & { readers?: Promise<unknown> })[]): Promise<void> {
  const results = await Promise.allSettled(hosts.flatMap(host => [
    host.readers ? host.readers.then(() => host.client.dispose()) : host.client.dispose(),
    host.executionHost.dispose()
  ]))
  const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
  if (errors.length > 0) throw new AggregateError(errors, 'Failed to dispose prepared Runtime hosts.')
}

function retireReaders(host: RuntimeHost) {
  const pending = Array.from(host.historyObservationDisposers, release => release()).filter(Boolean)
  return pending.length ? Promise.allSettled(pending) : undefined
}

/** A scheduler may abandon this read without stopping the retained Session or its Run. */
async function observeProgressRead<T>(signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
  if (!signal) return await read()
  signal.throwIfAborted()
  let abort!: () => void
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try { return await Promise.race([read(), cancelled]) }
  finally { signal.removeEventListener('abort', abort) }
}

type ResolvedAgentInputTarget =
  | { kind: 'configured-control'; hostId: string; control: AgentSessionControl }
  | { kind: 'space-member-target'; hostId: string; target: SpaceMemberAgentInputTarget['target'] }
type AgentInputClient = Pick<SpaceMemberClient, 'statusAgent' | 'submitAgentPrompt' | 'inspectAgentInput' |
  'inspectAgentPromptSubmission' | 'stopAgentInputWaiting' | 'rejoinAgentInputWaiting' | 'signalAgent'>

function inputRouteRecord(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) ||
    Reflect.ownKeys(value).some(key => typeof key !== 'string' || !fields.includes(key))) throw new AgentMuxError(
      'The Agent input route must contain only its declared identity fields.', 'INVALID_CONTROL_REQUEST')
  return value as Record<string, unknown>
}
function inputRouteString(value: unknown): string {
  if (typeof value !== 'string' || !value || /[\0\r\n]/u.test(value)) throw new AgentMuxError(
    'The Agent input route identity is invalid.', 'INVALID_CONTROL_REQUEST')
  return value
}
function configuredAgentInputControl(value: unknown): AgentSessionControl {
  const control = inputRouteRecord(value, ['kind', 'hostId', 'agentSessionId', 'run'])
  if (control.kind !== 'agent') throw new AgentMuxError('The configured input route must name its original Agent Session.', 'INVALID_CONTROL_REQUEST')
  const run = inputRouteRecord(control.run, ['runId'])
  return { kind: 'agent', hostId: inputRouteString(control.hostId), agentSessionId: inputRouteString(control.agentSessionId),
    run: { runId: inputRouteString(run.runId) } }
}
function parseAgentInputTarget(value: AgentSessionControl | AgentInputTarget): ResolvedAgentInputTarget {
  const route = inputRouteRecord(value, value?.kind === 'agent' ? ['kind', 'hostId', 'agentSessionId', 'run'] : ['kind', 'control', 'target'])
  if (route.kind === 'agent') {
    const control = configuredAgentInputControl(route)
    return { kind: 'configured-control', hostId: control.hostId, control }
  }
  if (route.kind === 'configured-control') {
    const exact = inputRouteRecord(value, ['kind', 'control']), control = configuredAgentInputControl(exact.control)
    return { kind: 'configured-control', hostId: control.hostId, control }
  }
  if (route.kind !== 'space-member-target') throw new AgentMuxError('Select an exact configured Agent control or original Space member input target.', 'INVALID_CONTROL_REQUEST')
  const exact = inputRouteRecord(value, ['kind', 'target']), member = inputRouteRecord(exact.target, ['hostId', 'target'])
  const target = parseSpaceMemberTarget(member.target)
  if (!target.expectedAdmission) throw new AgentMuxError(
    'Source input must retain its original creation C or association L. No current placement is substituted.', 'SPACE_MEMBER_ADMISSION_UNCONFIRMED')
  return { kind: 'space-member-target', hostId: inputRouteString(member.hostId),
    target: { hostId: inputRouteString(member.hostId), target: { ...target, expectedAdmission: target.expectedAdmission } } }
}
const agentInputSessionId = (route: ResolvedAgentInputTarget) => route.kind === 'configured-control' ? route.control.agentSessionId : route.target.target.agentSessionId
const agentInputRun = (route: ResolvedAgentInputTarget) => route.kind === 'configured-control' ? route.control.run : route.target.target.expectedRun

export class RuntimeController {
  private readonly meshSpace = new MeshSpaceConnections(async ({ domain, ...device }, signal) => {
    const { offer } = await this.callOriginalCore('local', 'mesh.group.link', { domain, networkId: domain, ...device }, { signal })
    return await openNativeDeviceConnection(offer, signal)
  })
  private readonly hosts = new Map<string, RuntimeHost>()
  private readonly toolkitRuns = new Map<string, (event: AgentMuxClientEvent) => void>()
  private readonly toolkitRunObservers = new Map<string, Set<(event: AgentMuxClientEvent) => void>>()
  private readonly clients = new Set<WebContents>()
  private readonly timelineBodyReaders = new Map<WebContents, ReadonlySet<string>>()
  // View subscriptions outlive a failed attachment or revocation of a control lease.
  private readonly terminalEventReaders = new Map<string, Set<WebContents>>()
  private readonly sessionAttachmentOwners = new Map<string, SessionAttachmentOwner>()
  private readonly sessionAttachmentLeases = new Map<string, SessionAttachmentLease>()
  private readonly sessionAttachmentTails = new Map<string, Promise<void>>()
  // SDK replay cannot currently be canceled. Keep one pending read per exact Run even if a
  // timed-out pane is recreated; a client deadline must not accumulate transient attachments.
  private readonly sessionReplayReads = new Map<string, Promise<SessionReplayResult>>()
  private readonly rendererGenerations = new Map<number, number>()
  private readonly hostReconfigurationReservations = new Set<string>()
  private readonly executorConfigReservations = new Set<string>()
  private readonly admittedExecutorLaunches = new Map<string, number>()
  private readonly terminalColorQueryRemainders = new Map<string, { text: string; throughByte: number }>()
  private readonly pendingAgentColorQueryReplies = new Map<string, string>()
  private readonly readyAgentColorQueryRuns = new Map<string, string>()
  private terminalViewColors: TerminalOscColorQueryReplyColors = {
    foreground: '#ffffff',
    background: '#000000'
  }
  private hostSignatures = new Map<string, string>()
  private readonly endpointWarnings = new Map<string, RuntimeEndpointWarning>()
  private readonly observationWarnings = new Map<string, RuntimeEndpointWarning>()
  private readonly endpointConnections = new Map<AgentMuxClient, Promise<void>>()

  constructor(
    private readonly agentSessionStore: AgentMuxAgentSessionStore,
    private readonly connectRuntimeClient: DesktopRuntimeConnector,
    private readonly scratchTopics: ScratchTopics = new ScratchTopics(),
    /**
     * 进程资源采样器。挂在 controller 上是因为 pid 从这条事件流上流过；采样本身仍由订阅
     * 驱动，没人看面板时它一次 `ps` 都不会起。可注入是为了让测试喂假的 `ps` 输出——
     * 否则只能给它开一个测试专用的取数口，那条口用户永远不走，坏了也不会有人知道。
     */
    readonly resourceSampler: ProcessResourceSampler = new ProcessResourceSampler(),
    private readonly savedDeviceRoutes?: (runtimeId: string) => Promise<SavedDeviceRoute[]>
  ) {}

  setTerminalViewColors(colors: TerminalOscColorQueryReplyColors): void {
    this.terminalViewColors = { ...colors }
  }

  private readonly inputPerformance = createInputPerformanceRecorder()
  private readonly performanceObservation = new MainPerformanceDiagnostics()

  async performanceDiagnostics(signal: AbortSignal, generation: number) {
    return this.performanceObservation.observe([...this.hosts.values()], () => ({ processId: process.pid, observedAt: Date.now(),
      input: this.inputPerformance.snapshot(), carrier: hostedCarrierPerformance.snapshot() }), signal, generation)
  }

  resourceOwnerCounts(): { sessionAttachmentOwners: number; sessionAttachmentLeases: number } {
    return {
      sessionAttachmentOwners: this.sessionAttachmentOwners.size,
      sessionAttachmentLeases: this.sessionAttachmentLeases.size
    }
  }

  /** Observe already-connected owners; this never reconnects, stops, attaches, or removes a Run. */
  async resourceUsageObservation(): Promise<RuntimeUsage[]> {
    const hosts = [...this.hosts]
    const storage = new Map<string, Promise<Pick<RuntimeUsage, 'runtimeStorage' | 'runtimeStorageUnavailable' | 'runtimeStorageObservedAt'>>>()
    const observeStorage = async (client: AgentMuxClient) => {
      try {
        const directory = (await client.runtimeDiagnostics()).ctxmux.state.servingDirectory
        if (directory === null) return { runtimeStorage: null, runtimeStorageUnavailable: 'Current Runtime state directory is unverified', runtimeStorageObservedAt: null }
        if (!storage.has(directory)) storage.set(directory, runtimeStorageUsage(directory).then(
          (runtimeStorage) => ({ runtimeStorage, runtimeStorageUnavailable: null, runtimeStorageObservedAt: Date.now() }),
          (error: unknown) => ({ runtimeStorage: null, runtimeStorageUnavailable: error instanceof Error ? error.message : String(error), runtimeStorageObservedAt: null })
        ))
        return await storage.get(directory)!
      } catch (error) {
        return { runtimeStorage: null, runtimeStorageUnavailable: error instanceof Error ? error.message : String(error), runtimeStorageObservedAt: null }
      }
    }
    return await Promise.all(hosts.map(async ([hostId, { client, executionHost }]): Promise<RuntimeUsage> => {
      const [resources, endpoint] = await Promise.all([
        client.runtimeResourceSnapshot().then(
          (resources) => ({ resources, unavailable: null }),
          (error: unknown) => ({ resources: null, unavailable: error instanceof Error ? error.message : String(error) })
        ),
        executionHost.kind === 'local'
          ? observeStorage(client)
          : Promise.resolve({ runtimeStorage: null, runtimeStorageUnavailable: 'Remote Runtime storage is unavailable', runtimeStorageObservedAt: null })
      ])
      return {
        hostId,
        ...resources,
        ...endpoint,
        process: {
          cpuPercent: null,
          rssKib: null,
          unavailable: 'ctxmux does not publish its daemon PID'
        }
      }
    }))
  }

  async prepare(config: AppConfig): Promise<RuntimePreparation> {
    const previousSignatures = this.hostSignatures
    const nextSignatures = signatures(config)
    for (const next of config.hosts) {
      if (next.kind !== 'ssh' || !next.runtimeId) continue
      const existing = this.hosts.get(next.id)
      const known = (existing ? runtimeOwner(existing.client) : null)?.runtimeId ??
        (existing?.config.kind === 'ssh' ? existing.config.runtimeId : undefined)
      if (known && known !== next.runtimeId) {
        throw new AgentMuxError(`Runtime binding is immutable for ${next.id}. Configure another endpoint for a different Runtime.`, 'RUNTIME_OWNER_MISMATCH')
      }
    }
    const changed = config.hosts.filter(
      (host) => this.hostSignatures.get(host.id) !== nextSignatures.get(host.id)
    )
    const launcherUpdates: NonNullable<RuntimePreparation['launcherUpdates']> = changed.flatMap(next => {
      const existing = this.hosts.get(next.id), expectedSignature = this.hostSignatures.get(next.id)
      if (next.kind !== 'ssh' || !next.runtimeId || existing?.config.kind !== 'ssh' ||
        existing.config.runtimeId !== next.runtimeId || expectedSignature === undefined ||
        existing.config.remoteCommand === next.remoteCommand || !isSshHostedClient(existing.client)) return []
      const { remoteCommand: _nextCommand, ...nextRoute } = next
      const { remoteCommand: _previousCommand, ...previousRoute } = existing.config
      if (hostSignature(nextRoute) !== hostSignature(previousRoute)) return []
      return [{ config: { ...next, runtimeId: next.runtimeId }, client: existing.client, expectedSignature }]
    })
    const launcherHostIds = new Set(launcherUpdates.map(update => update.config.id))
    const routeUpdates: NonNullable<RuntimePreparation['routeUpdates']> = changed.flatMap(next => {
      const existing = this.hosts.get(next.id), expectedSignature = this.hostSignatures.get(next.id)
      if (launcherHostIds.has(next.id) || next.kind !== 'ssh' || !next.runtimeId || existing?.config.kind !== 'ssh' ||
        existing.config.runtimeId !== next.runtimeId || expectedSignature === undefined ||
        !isSshHostedClient(existing.client)) return []
      return [{ config: { ...next, runtimeId: next.runtimeId }, client: existing.client, expectedSignature }]
    })
    const retainedHostIds = new Set([...launcherHostIds, ...routeUpdates.map(update => update.config.id)])
    const removedHostIds = [...this.hostSignatures.keys()].filter((id) => !nextSignatures.has(id))
    const retiringHostIds = [
      ...removedHostIds,
      ...changed.flatMap((host) => this.hosts.has(host.id) && !retainedHostIds.has(host.id) ? [host.id] : [])
    ]
    const changingHostIds = [...retiringHostIds, ...routeUpdates.map(update => update.config.id)]
    this.assertHostsIdle(changingHostIds)
    const preparation: RuntimePreparation = {
      hosts: [], removedHostIds, hostSignatures: nextSignatures, reservedHostIds: [], launcherUpdates, routeUpdates
    }
    try {
      const results = await Promise.allSettled(changed.map(async host => {
        const route = routeUpdates.find(update => update.config.id === host.id)
        if (route) {
          route.candidate = await route.client.prepareRoute({ ...route.config, hostId: route.config.id })
          route.executionHost = createExecutionHost(route.config)
          this.assertLauncherUpdateCurrent(route)
          route.candidate.assertCurrent()
          return undefined
        }
        const update = launcherUpdates.find(update => update.config.id === host.id)
        if (!update) return await this.prepareHost(host)
        // A slow or failed probe cannot reserve healthy input on the retained consumer.
        const probe = await this.prepareHost(update.config)
        try {
          await probe.client.connectRuntime()
          const owner = runtimeOwner(probe.client)
          if (owner?.availability !== 'connected' || owner.runtimeId !== update.config.runtimeId) {
            throw new AgentMuxError('The candidate launcher did not confirm the original Runtime. Its current connection and Runs were retained.', 'RUNTIME_OWNER_MISMATCH')
          }
          this.assertLauncherUpdateCurrent(update)
        } finally { await disposePrepared([probe]) }
        return undefined
      }))
      const prepared = results.flatMap((result) => result.status === 'fulfilled' && result.value ? [result.value] : [])
      preparation.hosts = prepared
      const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length === 1) throw errors[0]
      if (errors.length > 1) throw new AggregateError(errors, 'Multiple Runtime hosts failed preparation.')

      this.assertHostsIdle(changingHostIds)
      const observedOperationRevisions = retiringHostIds.map(id => this.hosts.get(id)?.operationRevision)
      if (retiringHostIds.length > 0) await this.assertConfigurable(retiringHostIds, nextSignatures)
      if (this.hostSignatures !== previousSignatures) {
        throw new AgentMuxError('Runtime Host configuration changed during preparation. Retry the edit against the current Host.', 'RUNTIME_OWNER_CHANGED')
      }
      // Retiring a route requires current Run and durable reference facts. A local operation
      // admitted while reading them may have changed those facts even if it already settled.
      for (const [index, id] of retiringHostIds.entries()) {
        if (this.hosts.get(id)?.operationRevision !== observedOperationRevisions[index]) {
          throw new AgentMuxError(`Runtime host ${id} received work during the configuration check. Retry this edit.`, 'SETTING_RESOURCE_IN_USE')
        }
      }
      this.assertHostsIdle(changingHostIds)
      const candidates = [...this.hosts.entries()].filter(([id]) => nextSignatures.has(id) &&
        !prepared.some(host => host.id === id)).map(([id, host]) => ({ id, ...host, warning: this.endpointWarnings.get(id) }))
      const runtimeBindings = new Map([...candidates, ...prepared].flatMap(host => {
        const identity = runtimeOwner(host.client)
        return host.config.kind === 'ssh' && identity?.availability === 'connected' && (!host.warning || host.warning.availability === 'connected')
          ? [[host.id, identity.runtimeId] as const] : []
      }))
      const boundConfig = {
        ...config,
        hosts: config.hosts.map(host => host.kind === 'ssh' && runtimeBindings.has(host.id)
          ? { ...host, runtimeId: runtimeBindings.get(host.id)! } : host)
      }
      preparation.hostSignatures = signatures(boundConfig)
      preparation.runtimeBindings = runtimeBindings
      preparation.configs = boundConfig.hosts
      for (const hostId of changingHostIds) this.hostReconfigurationReservations.add(hostId)
      preparation.reservedHostIds = changingHostIds
      return preparation
    } catch (error) {
      try { await this.discard(preparation) }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Runtime preparation and cleanup both failed.') }
      throw error
    }
  }

  validatePreparation(preparation: RuntimePreparation): void {
    for (const update of [...preparation.launcherUpdates ?? [], ...preparation.routeUpdates ?? []]) this.assertLauncherUpdateCurrent(update)
    for (const update of preparation.routeUpdates ?? []) update.candidate?.assertCurrent()
  }

  commit(preparation: RuntimePreparation): void {
    try {
      for (const update of preparation.launcherUpdates ?? []) update.client.setRemoteCommand(update.config.remoteCommand)
      for (const update of preparation.routeUpdates ?? []) {
        update.candidate!.activate()
        const host = this.hosts.get(update.config.id)!
        const previous = host.executionHost; host.executionHost = update.executionHost!
        void previous.dispose().catch(error => console.error('Retired execution route cleanup failed', error))
      }
      const retired = new Map<string, RuntimeHost>()
      for (const id of preparation.removedHostIds) {
        const host = this.hosts.get(id)
        if (host) retired.set(id, host)
        this.hosts.delete(id)
        this.endpointWarnings.delete(id)
        this.clearHostObservationWarnings(id)
      }
      for (const prepared of preparation.hosts) {
        const previous = this.hosts.get(prepared.id)
        if (previous) retired.set(prepared.id, previous)
        this.clearHostObservationWarnings(prepared.id)
        const unsubscribe = prepared.client.onEvent((event) => {
          if (this.hosts.get(prepared.id)?.client === prepared.client) this.publish(prepared.id, event)
        }, { observeMessages: true })
        this.hosts.set(prepared.id, { ...prepared, unsubscribe, historyObservationDisposers: new Set(), activeOperations: 0, operationRevision: 0 })
        if (prepared.warning) this.endpointWarnings.set(prepared.id, prepared.warning)
        else this.endpointWarnings.delete(prepared.id)
      }
      for (const config of preparation.configs ?? []) {
        const host = this.hosts.get(config.id)
        if (host) host.config = config
      }
      this.hostSignatures = preparation.hostSignatures
      for (const hostId of preparation.runtimeBindings?.keys() ?? []) {
        this.observationWarnings.delete(JSON.stringify([hostId, RUNTIME_BINDING_SAVE_STEP]))
      }
      for (const prepared of preparation.hosts) {
        if ('runtimeOwnerIdentity' in prepared.client) this.connectEndpointInBackground(prepared.id, prepared.client)
      }
      for (const [id, host] of retired) {
        const readers = retireReaders(host)
        host.unsubscribe()
        void disposePrepared([{ id, ...host, ...(readers ? { readers } : {}) }]).catch((error) => {
          console.error(`Failed to dispose retired Runtime host ${id}`, error)
        })
      }
    } finally {
      for (const hostId of preparation.reservedHostIds) {
        this.hostReconfigurationReservations.delete(hostId)
      }
    }
  }

  async discard(preparation: RuntimePreparation): Promise<void> {
    for (const hostId of preparation.reservedHostIds) this.hostReconfigurationReservations.delete(hostId)
    const cleanup = await Promise.allSettled([
      disposePrepared(preparation.hosts),
      ...(preparation.routeUpdates ?? []).flatMap(update => [update.candidate?.dispose(), update.executionHost?.dispose()])
    ])
    const errors = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length > 0) throw new AggregateError(errors, 'Failed to discard prepared Runtime configuration.')
  }

  attach(client: WebContents): () => void {
    this.clients.add(client)
    if (!this.rendererGenerations.has(client.id)) this.rendererGenerations.set(client.id, 0)
    const releaseAttachments = (): void => {
      this.rendererGenerations.set(client.id, (this.rendererGenerations.get(client.id) ?? 0) + 1)
      this.timelineBodyReaders.delete(client)
      for (const [key, readers] of this.terminalEventReaders) {
        readers.delete(client)
        if (readers.size === 0) this.terminalEventReaders.delete(key)
      }
      void this.releaseSessionAttachments(client.id).catch((error) => {
        console.error('Failed to release Renderer-owned Session Attachments', error)
      })
    }
    const onNavigation = (details: { isMainFrame?: boolean; isSameDocument?: boolean }): void => {
      if (details.isMainFrame === false || details.isSameDocument) return
      releaseAttachments()
    }
    client.on('did-start-navigation', onNavigation)
    client.on('render-process-gone', releaseAttachments)
    client.on('destroyed', releaseAttachments)
    return () => {
      client.off('did-start-navigation', onNavigation)
      client.off('render-process-gone', releaseAttachments)
      client.off('destroyed', releaseAttachments)
      this.clients.delete(client)
      releaseAttachments()
    }
  }

  /** Read the existing navigation owner; absence is not a ready Renderer. */
  rendererGeneration(client: WebContents): number | null {
    return this.clients.has(client) && !client.isDestroyed() ? this.rendererGenerations.get(client.id) ?? null : null
  }

  timelineBodyDemand(client: WebContents, input: Parameters<import('../shared/contracts.js').AgentMuxDesktopApi['sessions']['timelineBodyDemand']>[0]): number | null {
    const generation = this.rendererGeneration(client)
    if (input === null) return generation
    if (generation === null || input.generation !== generation) return null
    const { sources } = input
    if (sources === null) this.timelineBodyReaders.delete(client)
    else this.timelineBodyReaders.set(client, new Set(sources.map(source => JSON.stringify([source.hostId, source.agentSessionId]))))
    return generation
  }

  setTerminalEventDemand(client: WebContents, hostId: string, runId: string, active: boolean): void {
    const key = terminalInputKey(hostId, runId)
    const readers = this.terminalEventReaders.get(key)
    if (active) {
      if (readers) readers.add(client)
      else this.terminalEventReaders.set(key, new Set([client]))
    } else if (readers) {
      readers.delete(client)
      if (readers.size === 0) this.terminalEventReaders.delete(key)
    }
  }

  /** Cached public identities from connected hosts only; no lifecycle or probing action. */
  connectedRuntimeIdentities() {
    return [...this.hosts].flatMap(([hostId, host]) => {
      try { return [{ hostId, identity: host.client.runtimeIdentity() }] }
      catch { return [] }
    })
  }

  executionHost(hostId: string, expectedConnection?: HostConfig): ExecutionHost {
    const host = this.hosts.get(hostId)
    if (expectedConnection && !sameHostConnectionConfiguration(host?.config, expectedConnection)) {
      throw new AgentMuxError(ORIGINAL_FILE_HOST_CHANGED.message, ORIGINAL_FILE_HOST_CHANGED.code)
    }
    if (!host) throw new Error(`Runtime host is not configured: ${hostId}`)
    return host.executionHost
  }

  async checkHost(config: HostConfig): Promise<{ detail: string }> {
    const client = await this.connectRuntimeClient(config, this.agentSessionStore, { connectOnDemand: true })
    try {
      const expectedRuntimeId = config.kind === 'ssh' ? config.runtimeId : undefined
      const { owner } = await callOriginalDesktopHost(client, 'runtime.owner.identity',
        expectedRuntimeId ? { expectedRuntimeId } : {}, {})
      if (expectedRuntimeId && owner.runtimeId !== expectedRuntimeId)
        throw new AgentMuxError('The saved connection returned a different Runtime.', 'RUNTIME_OWNER_MISMATCH')
      if (owner.availability !== 'connected')
        throw new AgentMuxError('The saved Core identity is not confirmed yet.', 'CONTROL_UNAVAILABLE')
      return { detail: `Core ${owner.runtimeId} · protocol ${owner.protocolVersion}` }
    } finally {
      await client.dispose()
    }
  }

  async providerCatalog(options: { observation: true }): Promise<ProviderCatalogObservation>
  async providerCatalog(): Promise<AgentCatalogEntry[]>
  async providerCatalog(options?: { observation: true }): Promise<AgentCatalogEntry[] | ProviderCatalogObservation> {
    const hosts = [...this.hosts]
    const step = 'Reading Provider catalog'
    const warnings = new Map<string, RuntimeEndpointWarning>()
    const results = await Promise.allSettled(hosts.map(async ([hostId, host]) => {
      let connected = false
      try {
        if (options?.observation) this.assertObservationHostConnection(hostId, host)
        connected = 'runtimeOwnerIdentity' in host.client && host.client.runtimeOwnerIdentity()?.availability === 'connected'
        const { catalog: entries } = await callOriginalDesktopHost(host.client, 'agent.provider.ls', { hostId: 'local' }, {})
        connected = true
        if (this.hosts.get(hostId) !== host) throw new AgentMuxError('The execution Host changed while reading its Provider catalog.', 'EXECUTOR_HOST_CHANGED')
        this.observationWarnings.delete(JSON.stringify([hostId, step]))
        return { hostId, entries }
      } catch (error) {
        const warning = observationWarning(hostId, step, error, connected)
        warnings.set(hostId, warning)
        if (this.hosts.get(hostId) === host) this.observationWarnings.set(JSON.stringify([hostId, step]), warning)
        throw error
      }
    }))
    const current = results.filter((result, index) => result.status === 'fulfilled' && this.hosts.get(hosts[index]![0]) === hosts[index]![1])
    if (hosts.length && !current.length) {
      const failure = results.find(result => result.status === 'rejected')
      throw failure?.status === 'rejected' ? failure.reason : new AgentMuxError('The execution Hosts changed while reading their Provider catalogs.', 'EXECUTOR_HOST_CHANGED')
    }
    for (const [index, result] of results.entries()) if (result.status === 'fulfilled' && this.hosts.get(hosts[index]![0]) !== hosts[index]![1]) {
      const hostId = hosts[index]![0]
      warnings.set(hostId, observationWarning(hostId, step,
        new AgentMuxError('The execution Host changed while reading its Provider catalog.', 'EXECUTOR_HOST_CHANGED'), false))
    }
    const catalog = new Map<string, AgentCatalogEntry>()
    const catalogsByHost: Record<string, AgentCatalogEntry[]> = Object.create(null)
    for (const result of current) {
      if (result.status !== 'fulfilled') continue
      catalogsByHost[result.value.hostId] = result.value.entries
      for (const entry of result.value.entries) {
        if (!catalog.has(entry.id)) catalog.set(entry.id, entry)
      }
    }
    const entries = [...catalog.values()]
    return options?.observation ? { catalog: entries, catalogsByHost, warnings: [...warnings.values()] } : entries
  }

  async discoverExecutors(hostId: string, options?: { refresh?: boolean }): Promise<import('../shared/contracts.js').HostExecutorInventory> {
    const host = this.hosts.get(hostId)
    if (!host) throw new AgentMuxError('The exact execution Host is not configured.', 'UNKNOWN_HOST')
    const inventory = await host.client.listHostExecutors({ refresh: options?.refresh ?? true })
    if (this.hosts.get(hostId) !== host) throw new AgentMuxError('The execution Host changed while reading its Executor inventory. Refresh this Host.', 'EXECUTOR_HOST_CHANGED')
    return { routeHostId: hostId, ...inventory }
  }

  async configureExecutor(hostId: string, input: import('@agentmux/core').AgentMuxHostExecutorConfigureInput): Promise<import('../shared/contracts.js').HostExecutorConfiguration> {
    const host = this.hosts.get(hostId)
    if (!host) throw new AgentMuxError('The exact execution Host is not configured.', 'UNKNOWN_HOST')
    if (this.hosts.get(hostId) !== host) throw new AgentMuxError('The execution Host changed before saving its Executor. Inspect this Host before another explicit save.', 'EXECUTOR_HOST_CHANGED')
    return { routeHostId: hostId, ...await host.client.configureHostExecutor(input) }
  }

  async detect(executorId: AgentExecutorId, hostId: string, config: AppConfig): Promise<ExecutorDetection> {
    const executor = Object.hasOwn(config.executors, executorId) ? config.executors[executorId] : undefined
    if (!executor) throw Object.assign(new Error(`Agent Executor not found: ${executorId}`), { code: 'SETTING_RESOURCE_NOT_FOUND' })
    const host = config.hosts.find((item) => item.id === hostId)
    if (!host) throw Object.assign(new Error(`Host not found: ${hostId}`), { code: 'SETTING_RESOURCE_NOT_FOUND' })
    const input = structuredClone({
      executorId,
      providerId: executor.providerId,
      command: executor.command,
      environmentRevision: executorEnvironmentRevision(executor.env),
      host
    })
    const environment = structuredClone(executor.env)
    const owner = this.hosts.get(hostId)
    const signature = hostSignature(input.host)
    let executable: string | undefined
    // Only this diagnostic requires a stable connection owner. Existing input routes keep their own contract.
    const assertOwner = (): RuntimeHost => {
      if (!owner || this.hosts.get(hostId) !== owner || this.hostSignatures.get(hostId) !== signature || this.hostReconfigurationReservations.has(hostId)) {
        throw Object.assign(new Error(`Host ${hostId} connection is unavailable or changed during the executable check. Refresh this check.`), { code: 'EXECUTOR_HOST_CHANGED' })
      }
      return owner
    }
    try {
      if (input.host.kind === 'local') {
        await prepareProcessEnvironmentFromLoginShell()
        return { input, ...await probeExecutorAvailability(
          desktopTemplateProviders.get(input.providerId), input.command, { env: environment }
        ) }
      }
      const current = assertOwner()
      await current.client.connect()
      assertOwner()
      const result = await current.client.probeExecutorAvailability(input.providerId, input.command, { env: environment })
      executable = result.executable
      assertOwner()
      return { input, ...result }
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code : 'EXECUTOR_CHECK_FAILED'
      return { input, availability: 'check-failed', ...(executable === undefined ? {} : { executable }),
        cause: { code, message: error instanceof Error ? error.message : String(error) } }
    }
  }

  async snapshot(config: AppConfig, requestedHostId?: string,
    readSavedTerminals?: () => Promise<ReadonlyMap<string, readonly string[]>>): Promise<RuntimeSnapshot> {
    const requestedHost = requestedHostId === undefined ? undefined : this.hosts.get(requestedHostId)
    const hosts = requestedHostId === undefined ? [...this.hosts] : requestedHost ? [[requestedHostId, requestedHost] as const] : []
    const cuts = hosts.map(([hostId, host]) => {
      const signature = this.hostSignatures.get(hostId)
      return { hostId, host, warning: this.endpointWarnings.get(hostId), current: () =>
        this.hosts.get(hostId) === host && this.hostSignatures.get(hostId) === signature }
    })
    const step = RUNTIME_MEMBERSHIP_READ_STEP
    const unobservedWarnings = new Map<string, RuntimeEndpointWarning>()
    const connected = new Set<string>()
    const savedTerminals = Promise.resolve().then(readSavedTerminals).then(
      ids => ({ ids } as const), error => ({ error } as const))
    if (requestedHostId !== undefined && !requestedHost) unobservedWarnings.set(requestedHostId,
      observationWarning(requestedHostId, step, new AgentMuxError('The original Runtime Host is no longer configured.', 'UNKNOWN_HOST'), false))
    const results = await Promise.allSettled(cuts.map(async ({ hostId, host: { client, config: hostConfig }, current }) => {
      if (hostConfig.kind === 'ssh' && runtimeOwner(client)?.availability !== 'connected') {
        const warning = this.endpointWarnings.get(hostId) ?? endpointWarning(hostId, RUNTIME_CONNECTION_STEP,
          new AgentMuxError('The endpoint has not completed its trusted Runtime connection. Other endpoints remain available.', 'RUNTIME_UNAVAILABLE'))
        unobservedWarnings.set(hostId, warning)
        // An established owner's lost stream already owns bounded reconnect and restoration.
        // Only the first observation needs Main's initial connection notification.
        if (!runtimeOwner(client)) this.connectEndpointInBackground(hostId, client)
        throw new AgentMuxError(warning.message, warning.code)
      }
      await this.connectedClient(hostId, 'runtime')
      connected.add(hostId)
      if (!current()) throw new Error('Runtime endpoint changed during its observation.')
      const owner = runtimeOwner(client)
      const saved = await savedTerminals
      const projection = await client.runtimeProjection({ retainedTerminalRunIds: 'ids' in saved ? saved.ids?.get(hostId) ?? [] : [] })
      return { hostId, client, projection, owner }
    }))
    const projections = results.flatMap((result, index) => {
      const cut = cuts[index]!, { hostId } = cut
      const key = JSON.stringify([hostId, step])
      const current = cut.current()
      if (result.status === 'fulfilled') {
        const owner = runtimeOwner(result.value.client), observed = result.value.owner
        const sameOwner = !observed || owner?.runtimeId === observed.runtimeId && owner.ownerInstanceId === observed.ownerInstanceId &&
          owner.availability === observed.availability && (!observed.ctxmux || owner.ctxmux?.instanceId === observed.ctxmux.instanceId)
        if (current && sameOwner) {
          if (this.endpointWarnings.get(hostId) === cut.warning) this.endpointWarnings.delete(hostId)
          this.observationWarnings.delete(key)
          return [result.value]
        }
      }
      if (!unobservedWarnings.has(hostId)) {
        const reason = result.status === 'rejected' ? result.reason : new Error('Runtime endpoint changed during its observation.')
        if (current && result.status === 'rejected' && !connected.has(hostId)) {
          this.endpointWarnings.set(hostId, endpointWarning(hostId, step, reason))
        } else {
          const available = current && connected.has(hostId) && (cut.host.config.kind !== 'ssh' || runtimeOwner(cut.host.client)?.availability === 'connected')
          const warning = observationWarning(hostId, step, reason, available)
          if (current && result.status === 'rejected') this.observationWarnings.set(key, warning)
          else unobservedWarnings.set(hostId, warning)
        }
      }
      return []
    })
    const workPlacementFor = this.workPlacementProjection()
    const sessions = projections.flatMap(({ hostId, client, projection }) => {
      const capabilities = providerCapabilitiesFrom(client)
      return projection.subjects.map(subject => projectSession({ ...subject, hostId }, config, capabilities, workPlacementFor))
    })
    const recoveryCandidates = projections.flatMap(({ hostId, client, projection }) => {
      // 与 sessions 同一个取值口。这条出口此前自己抄了一遍那句 registry 查询——两个都在投影
      // `capabilities`、都该按 Session 自己的 providerId 取，却是两份各自可漂移的表达式。
      const capabilitiesFor = providerCapabilitiesFrom(client)
      const projected = new Set(projection.subjects.flatMap((subject) => (
        subject.kind === 'agent' ? [subject.agentSession.agentSessionId] : []
      )))
      return client.agentSessions().flatMap((session): AgentSessionRecoveryCandidate[] => {
        if (projected.has(session.agentSessionId)) return []
        return [{
          agentSessionId: session.agentSessionId,
          ...(session.inputEpoch === undefined ? {} : { inputEpoch: session.inputEpoch }),
          hostId,
          workspacePath: session.workspacePath,
          providerId: session.providerId,
          executorId: session.executorId,
          ...projectNativeSourceFacts(session),
          ...retainedTaskTimes(session),
          ...(session.toolExecution ? { toolExecution: structuredClone(session.toolExecution) } : {}),
          ...workPlacementFor(hostId, session.toolExecution),
          ...(session.nativeHandle ? { nativeSessionId: session.nativeHandle.sessionId } : {}),
          capabilities: capabilitiesFor(session.providerId),
          ...(session.semanticStatus ? { semanticStatus: structuredClone(session.semanticStatus) } : {}),
          ...(session.retainedTaskIdle ? { retainedTaskIdle: true as const } : {}),
          ...structuredClone(projectSessionContinuity(session)),
          ...(session.terminalCapability
            ? { terminalCapability: structuredClone(session.terminalCapability) }
            : {}),
          label: agentFallbackLabel(config, { ...session, hostId }),
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          run: { ...session.run }
        }]
      })
    })
    const runtimeOwnershipWarnings = projections.flatMap(({ hostId, client }) => (
      client.runtimeIdentity().ownership === 'unverified' ? [hostId] : []
    ))
    const warnings = [...unobservedWarnings.values()]
    const saved = await savedTerminals
    if ('error' in saved) for (const cut of cuts) if (cut.current()) {
      warnings.push({ ...observationWarning(cut.hostId, SAVED_TERMINAL_READ_STEP, saved.error, connected.has(cut.hostId)),
        recovery: 'Retry reading the original workbench. Saved Regions and known Runs remain available.' })
    }
    const unobservedConnections = new Set(warnings.filter(warning => warning.scope !== 'observation').map(warning => warning.hostId))
    const runtimeEndpointWarnings = [...new Map([...this.endpointWarningSnapshot(requestedHostId)
      .filter(warning => warning.scope === 'observation' || !unobservedConnections.has(warning.hostId)), ...warnings]
      .map(warning => [JSON.stringify([warning.hostId, warning.step]), warning])).values()]
    return {
      hostTransports: Object.fromEntries((requestedHostId === undefined ? [...this.hosts.keys()] : [requestedHostId])
        .map(hostId => { const host = this.hosts.get(hostId); return [hostId, host ? hostTransportSnapshot(host.client) : null] })),
      hostTransportCut: this.hostTransportSequence,
      observedHostIds: projections.map(({ hostId }) => hostId),
      sessions, recoveryCandidates,
      ...(runtimeOwnershipWarnings.length > 0 ? { runtimeOwnershipWarnings } : {}),
      // A background connection can finish while another endpoint is being read. This cut still
      // did not observe that endpoint; keep its warning until the restored event's fresh resync.
      runtimeEndpointWarnings
    }
  }

  async readSessionNames(config: AppConfig, hostId?: string): Promise<SessionNameObservation> {
    const localHosts = config.hosts.filter(host => host.kind === 'local' && (hostId === undefined || host.id === hostId))
    try {
      const directories = await Promise.all(localHosts.map(host => this.agentSessionStore.readSessionDirectory(host.id)))
      const sessionNameMetadata = directories.flat().map(source => ({
        ...source, label: agentFallbackLabel(config, source)
      }))
      return { sessionNameMetadata }
    } catch (error) {
      return { sessionNameMetadataWarning: {
        code: error instanceof AgentMuxError ? error.code : 'SESSION_NAME_METADATA_UNAVAILABLE',
        message: `Saved Session names could not be read: ${error instanceof Error ? error.message : String(error)}`,
        recovery: 'Refresh the Session snapshot to retry reading the original Session store. Existing Agents remain available.'
      } }
    }
  }

  async readRemoteSessionNames(config: AppConfig, hostId: string): Promise<SessionNameObservation> {
    const host = this.hosts.get(hostId)
    const signature = this.hostSignatures.get(hostId)
    const owner = host ? runtimeOwner(host.client) : null
    const current = () => {
      if (host?.config.kind !== 'ssh' || this.hosts.get(hostId) !== host || this.hostSignatures.get(hostId) !== signature) return false
      const active = runtimeOwner(host.client)
      return active?.availability === 'connected' && active.runtimeId === owner?.runtimeId && active.ownerInstanceId === owner?.ownerInstanceId
    }
    try {
      if (!host || owner?.availability !== 'connected' || !current()) {
        throw new AgentMuxError('The original Host connection is unconfirmed. Saved names are kept.', 'RUNTIME_UNAVAILABLE')
      }
      const entries = await host.client.sessionDirectory('local')
      if (!current()) throw new AgentMuxError('The original Host changed while reading its saved names.', 'RUNTIME_OWNER_MISMATCH')
      if (entries.some(entry => entry.hostId !== 'local')) {
        throw new AgentMuxError('Saved Session names belong to another Host.', 'CONTROL_PROTOCOL_ERROR')
      }
      return { sessionNameMetadata: entries.map(entry => {
        const { agentSessionId, providerId, executorId, workspacePath, state, promptTitle } = entry
        const original = { agentSessionId, hostId, providerId, executorId, workspacePath, state }
        return { ...original, label: agentFallbackLabel(config, original), ...(promptTitle === undefined ? {} : { promptTitle }), ...retainedTaskTimes(entry) }
      }) }
    } catch (error) {
      return { sessionNameMetadataWarning: {
        code: error instanceof AgentMuxError ? error.code : 'SESSION_NAME_METADATA_UNAVAILABLE',
        message: `Saved Session names could not be read: ${error instanceof Error ? error.message : String(error)}`,
        recovery: 'Refresh the original Host to retry reading its saved Session names. Existing Agents remain available.',
        availability: current() ? 'connected' : 'unverified'
      } }
    }
  }

  /** Only dangerous template identity edits consult references; ordinary settings never wait here. */
  async reserveExecutorConfigEdit(current: AppConfig, next: AppConfig): Promise<() => void> {
    const changed = [...new Set([...Object.keys(current.executors), ...Object.keys(next.executors)])].filter((id) =>
      !Object.hasOwn(current.executors, id) || !Object.hasOwn(next.executors, id) ||
      current.executors[id]!.providerId !== next.executors[id]!.providerId)
    if (!changed.length) return () => {}
    for (const id of changed) this.executorConfigReservations.add(id)
    const release = () => { for (const id of changed) this.executorConfigReservations.delete(id) }
    try {
      for (const id of changed) {
        const existing = Object.hasOwn(current.executors, id) ? current.executors[id]! : undefined
        const requested = Object.hasOwn(next.executors, id) ? next.executors[id]! : undefined
        if (existing && requested && existing.providerId !== requested.providerId) {
          throw Object.assign(new Error(`Executor “${id}” has a fixed Provider. Choose a new Executor identity.`), { code: 'SETTING_IDENTITY_IMMUTABLE' })
        }
        if (!requested && (this.admittedExecutorLaunches.get(id) ?? 0) > 0) {
          throw Object.assign(new Error(`Executor “${id}” is used by an admitted launch. Keep this template until its launch completes.`), { code: 'SETTING_RESOURCE_IN_USE' })
        }
      }
      // The original local Store owns retained templates even without a running semantic Host.
      const local = current.hosts.find(host => host.kind === 'local')
      const sessions = local ? (await loadAgentSessionMetadata(this.agentSessionStore)).filter(session =>
        usesDesktopExecutorTemplate(local, session)) : []
      for (const id of changed) {
        const references = sessions.filter((session) => session.executorId === id)
        const requested = Object.hasOwn(next.executors, id) ? next.executors[id]! : undefined
        if (!requested && (references.length > 0 || (this.admittedExecutorLaunches.get(id) ?? 0) > 0)) {
          throw Object.assign(new Error(`Executor “${id}” is used by a retained Session or an admitted launch. Keep this template to preserve History and continuity.`), { code: 'SETTING_RESOURCE_IN_USE' })
        }
        if (requested && references.some((session) => session.providerId !== requested.providerId)) {
          throw Object.assign(new Error(`Executor “${id}” belongs to a different Provider in a retained Session. Choose a new Executor identity.`), { code: 'SETTING_IDENTITY_IMMUTABLE' })
        }
      }
      return release
    } catch (cause) {
      release()
      if (cause && typeof cause === 'object' && 'code' in cause &&
          (cause.code === 'SETTING_RESOURCE_IN_USE' || cause.code === 'SETTING_IDENTITY_IMMUTABLE')) throw cause
      throw Object.assign(new Error(`Cannot verify Executor references; this template change was not saved. ${cause instanceof Error ? cause.message : String(cause)}`), { code: 'SETTING_RESOURCE_REFERENCES_UNKNOWN' })
    }
  }

  async nativeAgentSessions(input: NativeAgentSessionsInput, config: AppConfig): Promise<NativeAgentSessionsResult> {
    if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['hostId', 'executorId', 'workspacePath'].includes(key)) ||
      typeof input.hostId !== 'string' || !input.hostId || typeof input.executorId !== 'string' || !input.executorId ||
      (input.workspacePath !== undefined && (typeof input.workspacePath !== 'string' || !isAbsolute(input.workspacePath) || input.workspacePath.includes('\0')))) {
      throw new AgentMuxError('Native Session discovery requires an exact Host, Executor and optional absolute Workspace directory.', 'INVALID_CONTROL_REQUEST')
    }
    const host = config.hosts.find(host => host.id === input.hostId)
    if (!host) throw new AgentMuxError('The selected native Session Host is unknown.', 'UNKNOWN_HOST')
    const route = this.hosts.get(input.hostId)
    if (!route) throw new AgentMuxError('The original native Session Host owner is unavailable. Existing work is retained; retry its connection.', 'RUNTIME_UNAVAILABLE')
    const { client } = route
    const runtimeId = runtimeOwner(client)?.runtimeId
    const workspace = input.workspacePath === undefined ? {} : { workspacePath: input.workspacePath }
    let catalog: Awaited<ReturnType<AgentMuxClient['listNativeAgentSessions']>>
    if (host.kind === 'ssh') catalog = await client.listHostNativeAgentSessions({ executorId: input.executorId, ...workspace })
    else {
      const executor = Object.hasOwn(config.executors, input.executorId) ? config.executors[input.executorId] : undefined
      if (!executor) throw new AgentMuxError(`Missing Executor on the selected Host: ${input.executorId}`, 'EXECUTOR_UNKNOWN')
      const configRevision = executorConfigurationRevision(executor)
      catalog = { ...await client.listNativeAgentSessions({ providerId: executor.providerId, env: executor.env, ...(executor.rotation ? { executorRotation: executor.rotation } : {}), ...workspace }),
        executorSource: { configRevision, ...(runtimeId === undefined ? {} : { runtimeId }) } }
    }
    if (this.hosts.get(input.hostId) !== route || runtimeId !== runtimeOwner(client)?.runtimeId ||
      (runtimeId !== undefined && catalog.executorSource?.runtimeId !== undefined && catalog.executorSource.runtimeId !== runtimeId)) {
      throw new AgentMuxError('The original native Session Host changed during discovery. Refresh its directory.', 'RUNTIME_OWNER_MISMATCH')
    }
    return { ...catalog, hostId: input.hostId, executorId: input.executorId }
  }

  /** Reads an exact discovered source; browsing never adopts a Session or starts its Run. */
  async nativeAgentHistory(input: NativeAgentHistoryInput, config: AppConfig, signal?: AbortSignal): Promise<NativeAgentHistoryResult> {
    if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['hostId', 'executorId', 'source', 'cursor', 'limit'].includes(key)) ||
      typeof input.hostId !== 'string' || !input.hostId || typeof input.executorId !== 'string' || !input.executorId) {
      throw new AgentMuxError('Reading a saved conversation requires its exact Host, Executor and discovered source.', 'INVALID_CONTROL_REQUEST')
    }
    const source = parseAgentNativeResumeSource(input.source)
    const host = config.hosts.find(host => host.id === input.hostId)
    if (!host) throw new AgentMuxError('The selected conversation Host is unknown.', 'UNKNOWN_HOST')
    const client = this.hosts.get(input.hostId)?.client
    if (!client) throw new AgentMuxError('The conversation Host is unavailable. The saved source and existing Agents are retained.', 'RUNTIME_UNAVAILABLE')
    const options = { source, ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.limit === undefined ? {} : { limit: input.limit }), ...(signal ? { signal } : {}) }
    if (host.kind === 'ssh') return { hostId: input.hostId, executorId: input.executorId, nativeSource: source,
      ...await client.readHostNativeAgentHistory({ executorId: input.executorId, ...options }) }
    const executor = Object.hasOwn(config.executors, input.executorId) ? config.executors[input.executorId] : undefined
    if (!executor || executor.providerId !== source.nativeHandle.providerId) {
      throw new AgentMuxError('The selected Executor does not own this conversation Provider.', 'EXECUTOR_UNKNOWN')
    }
    return { hostId: input.hostId, executorId: input.executorId, nativeSource: source,
      ...await client.readNativeAgentHistory({ ...options, commandOverride: executor.command, args: executor.args, env: executor.env, ...(executor.rotation ? { executorRotation: executor.rotation } : {}) }) }
  }

  async nativeAgentHistoryResource(input: NativeAgentHistoryResourceInput, config: AppConfig, signal?: AbortSignal): Promise<NativeAgentHistoryResourceResult> {
    if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['hostId', 'executorId', 'nativeSource', 'source', 'recordId', 'partIndex', 'expectedReference', 'turnId', 'offsetBytes', 'maxBytes', 'representation'].includes(key)) ||
      typeof input.hostId !== 'string' || !input.hostId || typeof input.executorId !== 'string' || !input.executorId) {
      throw new AgentMuxError('Reading recorded content requires its exact conversation and original part reference.', 'INVALID_CONTROL_REQUEST')
    }
    const nativeSource = parseAgentNativeResumeSource(input.nativeSource)
    const host = config.hosts.find(host => host.id === input.hostId)
    if (!host) throw new AgentMuxError('The selected conversation Host is unknown.', 'UNKNOWN_HOST')
    const client = this.hosts.get(input.hostId)?.client
    if (!client) throw new AgentMuxError('The conversation Host is unavailable. Original content and Agents are retained.', 'RUNTIME_UNAVAILABLE')
    const { hostId: _hostId, executorId: _executorId, ...request } = input
    const options = { ...request, nativeSource, ...(signal ? { signal } : {}) }
    if (host.kind === 'ssh') return { hostId: input.hostId, executorId: input.executorId, nativeSource,
      ...await client.readHostNativeAgentHistoryResource({ executorId: input.executorId, ...options }) }
    const executor = Object.hasOwn(config.executors, input.executorId) ? config.executors[input.executorId] : undefined
    if (!executor || executor.providerId !== nativeSource.nativeHandle.providerId) {
      throw new AgentMuxError('The selected Executor does not own this conversation Provider.', 'EXECUTOR_UNKNOWN')
    }
    return { hostId: input.hostId, executorId: input.executorId, nativeSource,
      ...await client.readNativeAgentHistoryResource({ ...options, commandOverride: executor.command, args: executor.args, env: executor.env, ...(executor.rotation ? { executorRotation: executor.rotation } : {}) }) }
  }

  /** Only the executing Host may resolve its private launch parameters, including for forks. */
  private usesHostExecutor(request: AgentLaunchInput): boolean {
    return Boolean(request.toolWorkspace) || this.hosts.get(request.hostId)?.config.kind === 'ssh'
  }

  async launchAgent(request: AgentLaunchInput, config: AppConfig, spatialIntent?: import('@agentmux/core').AgentMuxAgentCreationSpatialIntent, executionBindings?: Pick<AgentExecutionBindingService, 'create'>): Promise<AgentLaunchResult> {
    if (this.usesHostExecutor(request)) {
      return await this.launchAdmittedAgent(request, config, spatialIntent, executionBindings)
    }
    if (this.executorConfigReservations.has(request.executorId)) {
      throw Object.assign(new Error(`Executor “${request.executorId}” is being changed. Retry this new launch after its save completes.`), { code: 'SETTING_RESOURCE_IN_USE' })
    }
    this.admittedExecutorLaunches.set(request.executorId, (this.admittedExecutorLaunches.get(request.executorId) ?? 0) + 1)
    try {
      return await this.launchAdmittedAgent(request, config, spatialIntent, executionBindings)
    } finally {
      const remaining = this.admittedExecutorLaunches.get(request.executorId)! - 1
      if (remaining) this.admittedExecutorLaunches.set(request.executorId, remaining)
      else this.admittedExecutorLaunches.delete(request.executorId)
    }
  }

  /** Read only the original semantic namespace; no Native connection or fresh creation. */
  async readInputEpoch(hostId: string): Promise<string | null> {
    const client = this.configuredClient(hostId)
    const inputEpoch = 'runtimeOwnerIdentity' in client
      ? (await callOriginalDesktopHost(client, 'agent.input.epoch', { hostId: 'local' }, { transport: 'unix' })).inputEpoch
      : await client.readAgentInputEpoch() ?? null
    if (this.configuredClient(hostId) !== client) throw new AgentMuxError('The original creation Host changed during namespace observation. Keep the draft and choose its original target again.', 'RUNTIME_OWNER_MISMATCH')
    return inputEpoch
  }

  private async launchAdmittedAgent(request: AgentLaunchInput, config: AppConfig, spatialIntent?: import('@agentmux/core').AgentMuxAgentCreationSpatialIntent, executionBindings?: Pick<AgentExecutionBindingService, 'create'>): Promise<AgentLaunchResult> {
    return await this.trackHostOperation(request.hostId, async () => {
      const remoteCreation = this.usesHostExecutor(request)
      const client = await this.connectedClient(request.hostId, 'creation')
      const resource = request.toolWorkspace
      const sourceCoordinator = request.sourceCoordinator
      if (sourceCoordinator !== undefined && (!sourceCoordinator || typeof sourceCoordinator !== 'object' ||
          Object.keys(sourceCoordinator).some(key => !['hostId', 'runtimeId', 'resourceRuntimeId', 'workingDirectory'].includes(key)) ||
          sourceCoordinator.workingDirectory !== 'device-home' || sourceCoordinator.hostId !== 'local' || sourceCoordinator.hostId !== request.hostId ||
          ![sourceCoordinator.runtimeId, sourceCoordinator.resourceRuntimeId].every(value => typeof value === 'string' && !!value && !/[\0\r\n]/u.test(value)) || !resource))
        throw new AgentMuxError('This new Reach request requires its original local Coordinator and separate Source Runtime. Existing work is retained.', 'EXECUTION_BINDING_MISMATCH')
      if (resource) {
        if (!executionBindings || request.creationCaller || request.initialMessage || request.forkSource || request.nativeResumeSource || request.scratchTopicId) throw new AgentMuxError(
          'This explicit tool resource requires its original user-authorized creation owner.', 'EXECUTION_RESOURCE_NOT_AUTHORIZED')
        const selectedResource = config.workspaces.filter(workspace => workspace.id === resource.id)
        const selectedLaunch = config.workspaces.filter(workspace => workspace.id === request.executionWorkspaceId)
        if (selectedResource.length !== 1 || selectedResource[0]!.hostId !== resource.hostId || selectedResource[0]!.path !== resource.path ||
            !sourceCoordinator && (selectedLaunch.length !== 1 || selectedLaunch[0]!.hostId !== request.hostId || selectedLaunch[0]!.path !== request.workspacePath)) throw new AgentMuxError(
          'The original Agent or tool Workspace selection changed. Keep the original creation identity.', 'EXECUTION_BINDING_MISMATCH')
      }
      if (sourceCoordinator) {
        await this.assertExecutionCoordinator(sourceCoordinator)
        const environment = await client.hostEnvironment()
        if (this.configuredClient(sourceCoordinator.hostId) !== client || environment.homeDirectory !== request.workspacePath)
          throw new AgentMuxError('The original Coordinator home or carrier changed. Keep this request and its project draft; no substitute directory was selected.', 'EXECUTION_BINDING_MISMATCH')
      }
      const inventory = remoteCreation ? await client.listHostExecutors(sourceCoordinator || request.forkSource ? { executorId: request.executorId } : undefined) : undefined
      if (sourceCoordinator && inventory?.runtimeId !== sourceCoordinator.runtimeId) throw new AgentMuxError(
        'The selected Executor belongs to a different Coordinator Runtime. The original request and draft are retained.', 'RUNTIME_OWNER_MISMATCH')
      const selected = inventory?.executors.find(executor => executor.executorId === request.executorId)
      const executor = remoteCreation ? selected : Object.hasOwn(config.executors, request.executorId) ? config.executors[request.executorId] : undefined
      if (!executor) throw new AgentMuxError(`Missing Executor on the selected Host: ${request.executorId}`, 'EXECUTOR_UNKNOWN')
      if (request.nativeResumeSource !== undefined) {
        const source = parseAgentNativeResumeSource(request.nativeResumeSource)
        if (source.nativeHandle.providerId !== executor.providerId || source.workspacePath !== request.workspacePath || request.scratchTopicId !== undefined || request.forkSource !== undefined) {
          throw new AgentMuxError('Native resume must use the original Provider and execution directory without a Scratch Topic or fork.', 'INVALID_AGENT_NATIVE_RESUME_SOURCE')
        }
      }
      let preparedTopic: PreparedScratchAgentTopic | null = null
      let created: AgentMuxAgentSession
      let creation: AgentLaunchResult['creation']
      try {
        if (request.scratchTopicId !== undefined) {
          if (!request.agentSessionId) {
            throw new Error('Scratch Topic launches require an Agent Session identity')
          }
          const scratch = config.workspaces.find((workspace) => workspace.id === SCRATCH_WORKSPACE_ID)
          if (!scratch || scratch.hostId !== request.hostId || scratch.path !== request.workspacePath) {
            throw new Error('Scratch Topic launch does not match the configured Scratch workspace')
          }
          preparedTopic = await this.scratchTopics.prepareAgent(scratch, request.scratchTopicId, {
            providerId: executor.providerId,
            ...(request.expectedTopicPath === undefined ? {} : { expectedDirectoryPath: request.expectedTopicPath }),
            sessionId: request.agentSessionId
          })
        }
        // Topic 说明是 AgentMux 自己的话，作为 agentMuxNote 交给 Core 的出口署名进信封；
        // 用户的真实请求原样留在 prompt（user 段）。desktop 不自己拼信封，也不再把两者混成一段。
        const profileContext = profileAgentContext(config.profile)
        const agentMuxNote = [preparedTopic?.prompt, request.agentMuxNote, profileContext].filter(note => note?.trim()).join('\n\n')
        const hostIntent: AgentMuxHostAgentCreateInput | undefined = remoteCreation ? {
          executorId: request.executorId, executorRevision: request.executorRevision ?? selected!.configRevision,
          ...(spatialIntent ? { spatialIntent } : {}),
          workspacePath: preparedTopic?.absolutePath ?? request.workspacePath,
          createOperationId: request.createOperationId ?? mintObjectId(),
          ...(agentMuxNote ? { agentMuxNote } : {}),
          ...(preparedTopic ? { optionalContext: preparedTopic.optionalContext } : {}),
          ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
          ...(request.inputEpoch === undefined ? {} : { inputEpoch: request.inputEpoch }),
          ...(request.inputRuntimeId === undefined ? {} : { inputRuntimeId: request.inputRuntimeId }),
          ...(request.launchOptions === undefined ? {} : { launchOptions: request.launchOptions }),
          ...(request.forkSource === undefined ? {} : { forkSource: request.forkSource }),
          ...(request.derivedFrom === undefined ? {} : { derivedFrom: request.derivedFrom }),
          ...(request.nativeResumeSource === undefined ? {} : { nativeResumeSource: request.nativeResumeSource }),
          ...(request.cols === undefined ? {} : { cols: request.cols }), ...(request.rows === undefined ? {} : { rows: request.rows })
        } : undefined
        if (hostIntent) {
          hostIntent.agentSessionId = request.agentSessionId ?? await client.resolveAgentCreationSessionId(hostIntent.createOperationId!)
          const creationCaller = request.creationCaller ?? (request.initialMessage
            ? { agentSessionId: request.initialMessage.callerAgentSessionId, capability: request.initialMessage.capability } : undefined)
          if (creationCaller) {
            if (request.initialMessage && request.initialMessage.callerAgentSessionId !== creationCaller.agentSessionId) {
              throw new AgentMuxError('This original creation admission cannot authenticate another first-message author.', 'AGENT_CREATION_SOURCE_MISMATCH')
            }
            const source = await this.authorizedCallerHost(creationCaller)
            if (request.initialMessage?.threadId) hostIntent.threadId = request.initialMessage.threadId
            // Only the authoritative source sees its capability. The target consumes a signed,
            // one-creation admission against its explicitly registered source public key.
            hostIntent.initialMessageAdmission = await source.client.attestAgentCreation({
              caller: creationCaller,
              target: { runtimeId: inventory!.runtimeId, intentDigest: hostAgentCreationIntent(hostIntent) }
            })
          }
        }
        const localExecutor = !remoteCreation ? config.executors[request.executorId]! : undefined
        const boundCreation = resource && hostIntent ? async () => {
          const { agentSessionId, createOperationId } = hostIntent
          if (!agentSessionId || !createOperationId) throw new AgentMuxError(
            'The original split creation identity is unconfirmed. Its request is kept; no binding was created.', 'EXECUTION_INTENT_UNCONFIRMED')
          const resourceHost = await this.executionBindingHost(resource.hostId)
          if (sourceCoordinator && resourceHost.runtimeId !== sourceCoordinator.resourceRuntimeId) throw new AgentMuxError(
            'The original project Runtime changed. This request was not redirected to another Source.', 'RUNTIME_OWNER_MISMATCH')
          // Public operation IDs are opaque, not filesystem-safe binding IDs.
          // Keep the original intent intact and derive its stable private binding.
          const bindingId = originalExecutionBindingId(request.hostId, agentSessionId, createOperationId)
          // This reference observation never gates healthy creation. Main, not the
          // Renderer, identifies the original local public Coordinator route.
          const coordinator = this.executionCoordinatorTarget().catch(error => {
            this.endpointWarnings.set('local', endpointWarning('local', 'Reading execution coordinator identity', error))
            return undefined
          })
          let created: Awaited<ReturnType<AgentExecutionBindingService['create']>>
          try { created = await executionBindings!.create({ bindingId,
            agentHostId: request.hostId, agentRuntimeId: inventory!.runtimeId,
            resourceHostId: resource.hostId, resourceRuntimeId: resourceHost.runtimeId, resourceWorkspacePath: resource.path,
            resourceGrant: { scope: 'host-user', bindingId },
            agent: { ...hostIntent, agentSessionId, createOperationId } }) }
          catch (error) {
            const target = await coordinator
            if (target && error instanceof AgentMuxError && error.executionFailure?.reference.bindingId === bindingId &&
              error.executionFailure.reference.agentSessionId === agentSessionId && error.executionFailure.reference.createOperationId === createOperationId) {
              Object.assign(error, { executionRecovery: { coordinator: target, reference: error.executionFailure.reference, failure: error.executionFailure } })
            }
            throw error
          }
          return { session: created.session, creation: created.session.creation! }
        } : undefined
        const receipt = boundCreation ? await boundCreation() : hostIntent ? await client.createHostAgentWithDelivery(hostIntent) : await client.createAgentWithDelivery({
          providerId: executor.providerId,
          executorId: request.executorId,
          ...(spatialIntent ? { spatialIntent } : {}),
          workspacePath: preparedTopic?.absolutePath ?? request.workspacePath,
          ...executorLaunchConfiguration(localExecutor!),
          ...(agentMuxNote ? { agentMuxNote } : {}),
          ...(preparedTopic ? { optionalContext: preparedTopic.optionalContext } : {}),
          ...(request.launchOptions === undefined ? {} : { launchOptions: request.launchOptions }),
          ...(request.agentSessionId === undefined ? {} : { agentSessionId: request.agentSessionId }),
          ...(request.createOperationId === undefined ? {} : { createOperationId: request.createOperationId }),
          ...(request.forkSource === undefined ? {} : { forkSource: request.forkSource }),
          ...(request.derivedFrom === undefined ? {} : { derivedFrom: request.derivedFrom }),
          ...(request.nativeResumeSource === undefined ? {} : { nativeResumeSource: request.nativeResumeSource }),
          ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
          ...(request.inputEpoch === undefined ? {} : { inputEpoch: request.inputEpoch }),
          ...(request.inputRuntimeId === undefined ? {} : { inputRuntimeId: request.inputRuntimeId }),
          ...(request.initialMessage ? { initialMessage: request.initialMessage } : {}),
          ...(request.creationCaller ? { creationCaller: request.creationCaller } : {}),
          ...(request.cols === undefined ? {} : { cols: request.cols }),
          ...(request.rows === undefined ? {} : { rows: request.rows })
        })
        // Core's local Host is relative to that Core. Desktop controls use this client's route.
        created = { ...receipt.session, hostId: request.hostId }
        creation = receipt.creation
      } catch (error) {
        try {
          if (preparedTopic) await this.scratchTopics.discardPreparedIdentity(preparedTopic)
        } catch (cleanupError) {
          throw new AggregateError(
            [error, cleanupError],
            'Agent launch failed and its prepared Scratch identity could not be removed'
          )
        }
        throw error
      }
      return await this.projectAgentCreation(request.hostId, created, config, creation)
    })
  }

  /** Presentation of an already-confirmed original creation; never starts a Session. */
  async projectAgentCreation(hostId: string, original: AgentMuxAgentSession, config: AppConfig, creation = original.creation): Promise<AgentLaunchResult> {
      const client = this.configuredClient(hostId), created = { ...projectDesktopRecoverySession(original), hostId }
      const result: AgentLaunchResult = { created, ...(creation ? { creation } : {}), projectionFailures: [] }
      try {
        const session = await this.sessionByTarget(
          client,
          { kind: 'agent-session', agentSessionId: created.agentSessionId },
          config
        )
        if (session.kind !== 'agent' || session.id !== created.agentSessionId ||
          session.control.run.runId !== created.run.runId) {
          throw new Error(`Agent launch projected a different identity: ${created.agentSessionId}`)
        }
        result.session = session
      } catch (error) {
        result.projectionFailures.push({ step: 'session', message: error instanceof Error ? error.message : String(error) })
      }
      try {
        const timeline = await client.sessionTimeline(created.agentSessionId)
        if (timeline.agentSessionId !== created.agentSessionId) {
          throw new Error(`Agent launch returned a Timeline for another Session: ${timeline.agentSessionId}`)
        }
        result.timeline = { ...timeline, ...this.timelineRoute(hostId, timeline.sourceHostId) }
      } catch (error) {
        result.projectionFailures.push({ step: 'timeline', message: error instanceof Error ? error.message : String(error) })
      }
      return result
  }

  async executionCoordinatorTarget(): Promise<{ hostId: string; runtimeId: string }> {
    const client = this.configuredClient('local')
    const known = runtimeOwner(client)
    const owner = known ?? (await callOriginalDesktopHost(client, 'runtime.owner.identity', {}, {})).owner
    if (this.configuredClient('local') !== client) throw new AgentMuxError('The original Coordinator route changed. Its intent is retained.', 'RUNTIME_OWNER_MISMATCH')
    return { hostId: 'local', runtimeId: owner.runtimeId }
  }

  async assertExecutionCoordinator(target: { hostId: string; runtimeId: string }): Promise<void> {
    if (target.hostId !== 'local') throw new AgentMuxError('This original Coordinator is not this Desktop owner.', 'RUNTIME_OWNER_MISMATCH')
    const client = this.configuredClient('local')
    const { owner } = await callOriginalDesktopHost(client, 'runtime.owner.identity', { expectedRuntimeId: target.runtimeId }, {})
    if (this.configuredClient('local') !== client || owner.runtimeId !== target.runtimeId)
      throw new AgentMuxError('The original execution Coordinator Runtime does not match. Its request was not rerouted.', 'RUNTIME_OWNER_MISMATCH')
  }

  /**
   * 「这一个 Session 现在是什么」——解析单个 Session，不拉整张快照。
   *
   * 与 {@link snapshot} 的区别不是规模而是 RPC 形状：`snapshot` 为了给出 Timeline，对**每个** agent
   * Session 各发一次 `sessionTimeline`（见那里的 `Promise.allSettled`），所以「解析一个 Session」
   * 走 `snapshot` 的代价随房里 Session 数线性增长——而调用方只要那一个 Session 的 workspacePath
   * 与 providerId，一条 Timeline 都不看。这里只做一次 `runtimeProjection()`。
   *
   * 为什么仍要在主进程解析、而不是让 renderer 直接把 workspacePath 传进来：那会把「枚举任意
   * 路径下的文件」变成 renderer 能直接驱动的原语。身份必须由权威状态给出，便宜只能便宜在 RPC 上。
   *
   * 不接受 hostId：调用方（IPC 的 sessionId 入参）本来就只有 Session id，跨 host 找一遍是这个
   * 方法存在的理由。找不到返回 `null` 而不是抛——「这个 Session 不在了」是调用方要分辨的事实，
   * 不是异常。
   */
  async resolveSession(sessionId: string, config: AppConfig): Promise<SessionSnapshot | null> {
    const results = await Promise.allSettled([...this.hosts].map(async ([hostId, { client }]) => {
      await this.connectedClient(hostId)
      const subject = (await client.runtimeProjection()).subjects.find(candidate => (
        candidate.kind === 'agent' ? candidate.agentSession.agentSessionId === sessionId : candidate.run.runId === sessionId
      ))
      return subject ? { subject, hostId, client } : null
    }))
    const workPlacementFor = this.workPlacementProjection()
    const projected = await Promise.allSettled(results.map(async result => {
      if (result.status === 'rejected') throw result.reason
      const value = result.value
      return value ? projectSession({ ...value.subject, hostId: value.hostId }, config, providerCapabilitiesFrom(value.client), workPlacementFor) : null
    }))
    const matches = projected.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
    if (matches.length > 1) throw new AgentMuxError('Session identity is ambiguous across configured endpoints.', 'RUNTIME_OWNER_MISMATCH')
    if (matches[0]) return matches[0]
    const failure = projected.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
    return null
  }

  async agentCreation(hostId: string, agentSessionId: string) {
    const client = await this.connectedClient(hostId)
    const result = await client.inspectAgentCreation(agentSessionId)
    return { ...(result.kind === 'agent' ? projectDesktopRecoverySession(result) : result), hostId }
  }

  async continueAgentCreation(input: AgentMuxCreationContinueParams) {
    const request = parseCreationContinueParams(input)
    const client = this.configuredClient(request.hostId)
    const receipt = await client.continueAgentCreation({ createOperationId: request.createOperationId,
      ...(request.agentSessionId === undefined ? {} : { agentSessionId: request.agentSessionId }) })
    if (this.configuredClient(request.hostId) !== client) throw new AgentMuxError('The original creation Host changed. Its continuation result is unconfirmed.', 'RUNTIME_OWNER_MISMATCH')
    return parseCreationContinueResult({ ...receipt, hostId: request.hostId }, request)
  }

  async observeGoalAgent(hostId: string, agentSessionId: string) {
    return await (await this.connectedClient(hostId)).statusAgent(agentSessionId)
  }

  async resolveCreationSessionId(hostId: string, createOperationId: string): Promise<string> {
    return (await this.connectedClient(hostId)).resolveAgentCreationSessionId(createOperationId)
  }

  private async withDeviceHistory<T>(device: Awaited<ReturnType<RuntimeController['retainConfiguredReader']>>,
    read: (client: Awaited<ReturnType<typeof connectHostedHistoryReader>>) => Promise<T>) {
    try {
      const reader = await connectHostedHistoryReader(device)
      try {
        device.assertCurrent()
        const result = await read(reader)
        device.assertCurrent()
        return result
      } finally { await reader.dispose() }
    } finally { device.dispose() }
  }

  /** These observations allocate no Session, Provider watch or reading window.
   * A slow primary may lose the read without moving its other consumers. */
  private async historySnapshot<T>(hostId: string, host: RuntimeHost,
    read: (client: Pick<AgentMuxClient, 'sessionHistorySources' | 'sessionTimeline'>, signal?: AbortSignal) => Promise<T>,
    connectedOnly = false, expectedRuntimeId?: string) {
    return this.selectHostRead(hostId, expectedRuntimeId, undefined, async signal => {
      if (connectedOnly) this.assertObservationHostConnection(hostId, host)
      return { result: await read(host.client, signal), device: false }
    }, async (carrier, signal) => {
      const device = await this.retainConfiguredReader(host, carrier, signal)
      return { result: await this.withDeviceHistory(device, reader => read(reader, signal)), device: true }
    })
  }

  /** Read one retained identity through its original owner, without inventory, input or Run probing. */
  async sessionHistorySource(reference: import('../shared/contracts.js').SessionHistorySourceReference): Promise<import('../shared/contracts.js').SessionHistorySourceObservation> {
    const id = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim()) && !/[\0\r\n]/u.test(value)
    if (!reference || typeof reference !== 'object' || !id(reference.agentSessionId) ||
        ('hostId' in reference ? !id(reference.hostId) ||
          reference.checkOriginalSession !== undefined && reference.checkOriginalSession !== true ||
          Object.keys(reference).some(key => !['hostId', 'agentSessionId', 'checkOriginalSession'].includes(key))
          : !('runtimeId' in reference) || !id(reference.runtimeId) || Object.keys(reference).some(key => !['runtimeId', 'agentSessionId'].includes(key)))) {
      throw new TypeError('History metadata requires one exact Host or semantic Runtime and Session ID.')
    }
    try {
      const matches = 'hostId' in reference ? [...this.hosts].filter(([hostId]) => hostId === reference.hostId)
        : [...this.hosts].filter(([, host]) => {
          const owner = runtimeOwner(host.client)
          return owner?.availability === 'connected' && owner.runtimeId === reference.runtimeId
        })
      // A binding can identify the sole disconnected Host. Never let one
      // shadow a healthy confirmed route or choose between ambiguous aliases.
      if (!matches.length && 'runtimeId' in reference && this.savedDeviceRoutes) {
        for (const entry of this.hosts) {
          const { config, client } = entry[1]
          if (config.kind !== 'ssh' || config.runtimeId !== reference.runtimeId) continue
          const owner = runtimeOwner(client)
          if (!owner || owner.runtimeId === reference.runtimeId) matches.push(entry)
        }
      }
      if (matches.length !== 1) throw new AgentMuxError(matches.length
        ? 'The original Runtime has multiple configured routes. Its reference is retained; choose its exact Host.'
        : 'The original metadata owner is not available. Its Session reference is retained.', matches.length ? 'AMBIGUOUS_AGENT_SESSION' : 'RUNTIME_UNAVAILABLE')
      const [hostId, host] = matches[0]!, owner = runtimeOwner(host.client)
      const { result: sources, device } = await this.historySnapshot(hostId, host, (client, signal) =>
        client.sessionHistorySources({ agentSessionId: reference.agentSessionId, ...(signal ? { signal } : {}),
          ...('checkOriginalSession' in reference && reference.checkOriginalSession ? { checkOriginalSession: true } : {}) }),
        true, 'runtimeId' in reference ? reference.runtimeId : undefined)
      if (this.hosts.get(hostId) !== host || !device && !sameHistoryOwner(host.client, owner)) throw new AgentMuxError(
        'The original metadata owner changed during this read. Retry the retained reference.', 'EXECUTOR_HOST_CHANGED')
      if (sources.length > 1 || sources.some(source => source.agentSessionId !== reference.agentSessionId)) throw new AgentMuxError(
        'The metadata owner returned another Session. The original reference is retained.', 'CONTROL_PROTOCOL_ERROR')
      return { reference, source: sources[0] ? { ...sources[0], hostId, ...this.workPlacementProjection()(hostId, sources[0].history?.toolExecution) } : null, issue: null }
    } catch (error) {
      return { reference, source: null, issue: { code: error instanceof AgentMuxError ? error.code : 'HISTORY_SOURCE_UNAVAILABLE',
        message: error instanceof Error ? error.message : String(error), recovery: 'Retry this original identity. Existing work remains available.' } }
    }
  }

  async sessionHistorySources(options: SessionHistorySourcesRequest): Promise<SessionHistorySourcesObservation>
  async sessionHistorySources(): Promise<SessionHistoryDescriptor[]>
  async sessionHistorySources(options?: SessionHistorySourcesRequest): Promise<SessionHistoryDescriptor[] | SessionHistorySourcesObservation> {
    const hosts = [...this.hosts].filter(([id]) => options?.hostId === undefined || options.hostId === id)
    if (options?.hostId !== undefined && !hosts.length) throw new AgentMuxError('The original History Host is unavailable.', 'UNKNOWN_HOST')
    const step = 'Reading retained History sources'
    const pageSize = 64
    const warnings = new Map<string, RuntimeEndpointWarning>()
    const owners = hosts.map(([, host]) => options?.checkOriginalSession ? runtimeOwner(host.client) : null)
    const currentHost = (index: number) => {
      const [hostId, host] = hosts[index]!
      return this.hosts.get(hostId) === host && sameHistoryOwner(host.client, owners[index]!)
    }
    const results = await Promise.allSettled(hosts.map(async ([hostId, host], index) => {
      try {
        const { result: descriptors, device } = await this.historySnapshot(hostId, host, (client, signal) => options?.page
          ? client.sessionHistorySources({ limit: pageSize + 1, ...(signal ? { signal } : {}),
            ...(options.checkOriginalSession ? { checkOriginalSession: true } : {}),
            ...(options.afterAgentSessionId ? { afterAgentSessionId: options.afterAgentSessionId } : {}) })
          : signal ? client.sessionHistorySources({ signal }) : client.sessionHistorySources(), options?.observation)
        if (this.hosts.get(hostId) !== host) throw new AgentMuxError('The execution Host changed while reading its retained History sources.', 'EXECUTOR_HOST_CHANGED')
        // The selected device was fenced independently of the SSH event reader.
        if (device) owners[index] = null
        this.observationWarnings.delete(JSON.stringify([hostId, step]))
        return descriptors.map(descriptor => ({ ...descriptor, hostId }))
      } catch (error) {
        const warning = observationWarning(hostId, step, error, runtimeOwner(host.client)?.availability === 'connected')
        warnings.set(hostId, warning)
        if (this.hosts.get(hostId) === host) this.observationWarnings.set(JSON.stringify([hostId, step]), warning)
        throw error
      }
    }))
    const current = results.filter((result, index) => result.status === 'fulfilled' && currentHost(index))
    const failure = results.find(result => result.status === 'rejected')
    if (!options?.observation && failure?.status === 'rejected') throw failure.reason
    if (hosts.length && !current.length) {
      throw failure?.status === 'rejected' ? failure.reason : new AgentMuxError('The execution Hosts changed while reading their retained History sources.', 'EXECUTOR_HOST_CHANGED')
    }
    if (current.length !== results.filter(result => result.status === 'fulfilled').length) {
      const error = new AgentMuxError('The execution Host changed while reading its retained History sources.', 'EXECUTOR_HOST_CHANGED')
      if (!options?.observation) throw error
      for (const [index, result] of results.entries()) if (result.status === 'fulfilled' && !currentHost(index)) {
        const hostId = hosts[index]![0]
        warnings.set(hostId, observationWarning(hostId, step, error, false))
      }
    }
    const workPlacementFor = this.workPlacementProjection()
    const next: SessionHistoryReference[] = []
    const sources = current.flatMap(result => {
      if (result.status !== 'fulfilled') return []
      if (!options?.page || result.value.length <= pageSize) return result.value
      const { hostId, agentSessionId } = result.value[pageSize - 1]!
      next.push({ hostId, agentSessionId })
      return result.value.slice(0, pageSize)
    }).map(source => ({ ...source, ...workPlacementFor(source.hostId, source.history?.toolExecution) }))
    return options?.observation ? { sources, warnings: [...warnings.values()], ...(next.length ? { next } : {}) } : sources
  }

  private timelineRoute(hostId: string, sourceHostId: string | undefined) {
    return sourceHostId === 'local' && this.hosts.get(hostId)?.config.kind === 'ssh' ? { routeHostId: hostId } : undefined
  }

  async sessionTimeline(control: SessionHistoryReference) {
    const host = this.hosts.get(control.hostId)
    if (!host) throw new Error(`Runtime host is not configured: ${control.hostId}`)
    const { result: timeline } = await this.historySnapshot(control.hostId, host, client => client.sessionTimeline(control.agentSessionId))
    if (this.hosts.get(control.hostId) !== host) throw new Error('History host configuration changed while reading. Reopen conversation history.')
    if (timeline.agentSessionId !== control.agentSessionId) {
      throw new AgentMuxError(`Timeline snapshot belongs to another Session: ${timeline.agentSessionId}`, 'TIMELINE_IDENTITY_MISMATCH')
    }
    const route = this.timelineRoute(control.hostId, timeline.sourceHostId)
    return route ? { ...timeline, ...route } : timeline
  }

  async sessionTimelineObservations(sources: readonly SessionHistoryReference[]): Promise<SessionTimelineObservation[]> {
    return await Promise.all(sources.map(async source => {
      try { return { source, timeline: await this.sessionTimeline(source) } }
      catch (error) {
        return { source, issue: { code: error instanceof AgentMuxError ? error.code : 'TIMELINE_OBSERVATION_FAILED',
          message: error instanceof Error ? error.message : String(error) } }
      }
    }))
  }

  /** A retained Session can outlive its Run or the Host's observation stream.
   * Keep the original Hosted read intact. Only a saved, bound device uses
   * public RPC, under its own device principal and original owner fence. */
  private async readSessionRecord<M extends 'agent.history' | 'agent.history.usage' | 'agent.history.resource'>(
    control: SessionHistoryReference, method: M, input: AgentMuxRpcParams<M>, signal: AbortSignal | undefined,
    primary: (client: AgentMuxClient, signal?: AbortSignal) => Promise<AgentMuxRpcResult<M>>
  ): Promise<AgentMuxRpcResult<M>> {
    const host = this.hosts.get(control.hostId)
    if (!host) throw new Error(`History host is not configured: ${control.hostId}`)
    signal?.throwIfAborted()
    const check = (result: AgentMuxRpcResult<M>) => {
      if (this.hosts.get(control.hostId) !== host) throw new Error('History host configuration changed while reading. Reopen conversation history.')
      if (result.hostId !== 'local' || result.agentSessionId !== control.agentSessionId)
        throw new AgentMuxError('The read belongs to another original Session.', 'CONTROL_PROTOCOL_ERROR')
      if ('expectedReference' in input && (!('reference' in result) ||
        result.source.providerId !== input.source.providerId || result.source.nativeSessionId !== input.source.nativeSessionId ||
        result.recordId !== input.recordId || result.turnId !== input.turnId || result.partIndex !== input.partIndex ||
        result.reference !== input.expectedReference)) throw new Error('History resource response belongs to another recorded target.')
      return result
    }
    const result = await this.selectHostRead(control.hostId, undefined, signal,
      async attempt => check(await primary(host.client, attempt)),
      async ({ rpc }, attempt) => check(await rpc.call(method, input, { signal: attempt })))
    signal?.throwIfAborted()
    return { ...result, hostId: control.hostId }
  }

  async readSessionHistory(control: SessionHistoryReference,
    options: Omit<import('@agentmux/core').AgentSessionHistoryReadInput, 'hostId' | 'agentSessionId'>,
    signal?: AbortSignal): Promise<import('@agentmux/core').AgentSessionHistoryReadPage> {
    const input = { ...options, hostId: 'local', agentSessionId: control.agentSessionId }
    return this.readSessionRecord(control, 'agent.history', input, signal,
      (client, attempt) => client.readAgentSessionHistory(input, attempt ? { signal: attempt } : undefined))
  }

  async readSessionUsage(control: SessionHistoryReference,
    options: Pick<import('@agentmux/core').AgentSessionUsageInput, 'cursor' | 'limit'>,
    signal?: AbortSignal): Promise<import('@agentmux/core').AgentSessionUsagePage> {
    const input = { ...options, hostId: 'local', agentSessionId: control.agentSessionId }
    return this.readSessionRecord(control, 'agent.history.usage', input, signal,
      (client, attempt) => client.readAgentSessionUsage(input, attempt ? { signal: attempt } : {}))
  }

  /** Core owns remote and frozen invocations. Only older local control needs a Desktop template. */
  private sessionExecutorOptions(hostId: string, client: AgentMuxClient, config: AppConfig,
    session: { executorId: AgentExecutorId; providerId: AgentProviderId; creation?: { executorRevision?: string; executorInvocationDigest?: string } }): Pick<AgentMuxAgentResumeInput, 'commandOverride' | 'args' | 'env'> {
    const host = this.hosts.get(hostId)
    if (!host || host.client !== client) throw new AgentMuxError('The original Runtime Host connection changed. Keep its Session and retry through the current connection.', 'CONTROL_UNAVAILABLE')
    if (!usesDesktopExecutorTemplate(host.config, session)) return {}
    const executor = requireSessionExecutor(config, session)
    return { commandOverride: executor.command, args: executor.args, env: executor.env }
  }

  private sessionHistoryExecutorOptions(hostId: string, client: AgentMuxClient, config: AppConfig,
    history: NonNullable<SessionHistoryDescriptor['history']>): Pick<AgentMuxAgentResumeInput, 'commandOverride' | 'args' | 'env'> {
    // A retained transcript can be read by its Provider after a legacy template is removed.
    const executor = Object.hasOwn(config.executors, history.executorId) ? config.executors[history.executorId] : undefined
    if (history.nativeHandle?.kind === 'provider' && history.nativeHandle.transcriptPath && executor?.providerId !== history.providerId) {
      if (this.hosts.get(hostId)?.client !== client) throw new AgentMuxError('The original History Host changed.', 'CONTROL_UNAVAILABLE')
      return {}
    }
    return this.sessionExecutorOptions(hostId, client, config, history)
  }

  async sessionHistoryPage(
    control: SessionHistoryReference,
    options: SessionHistoryPageOptions | undefined,
    config: AppConfig,
    signal?: AbortSignal
  ): Promise<AgentSessionHistoryPage> {
    signal?.throwIfAborted()
    if (typeof control.agentSessionId !== 'string' || !control.agentSessionId) throw new Error('Conversation history requires an Agent Session.')
    if (this.hostReconfigurationReservations.has(control.hostId)) {
      throw new Error(`Runtime host is being reconfigured: ${control.hostId}`)
    }
    const host = this.hosts.get(control.hostId)
    if (!host) throw new Error(`Runtime host is not configured: ${control.hostId}`)
    let executor: Pick<AgentMuxAgentResumeInput, 'commandOverride' | 'args' | 'env'> = {}
    if (host.config.kind !== 'ssh') {
      const descriptor = (await host.client.sessionHistorySources({ agentSessionId: control.agentSessionId })).find(entry => entry.agentSessionId === control.agentSessionId)
      if (!descriptor) throw new Error(`History Agent Session is not stored on host: ${control.hostId}`)
      if (!descriptor.history) throw new Error('No native history locator was retained for this Session.')
      executor = this.sessionHistoryExecutorOptions(control.hostId, host.client, config, descriptor.history)
    }
    const request = {
      ...(options?.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options?.limit === undefined ? {} : { limit: options.limit }),
      ...(options?.refreshNativeSource === undefined ? {} : { refreshNativeSource: options.refreshNativeSource }),
      ...(options?.nativeSource === undefined ? {} : { nativeSource: options.nativeSource })
    }
    // Even ordinary native pages can confirm input receipts. Only the identity
    // probe may race. Send the exact page or explicit refresh once.
    const device = host.config.kind === 'ssh'
      ? await this.connectConfiguredConversation(control.hostId, signal ?? new AbortController().signal) : undefined
    if (this.hosts.get(control.hostId) !== host) {
      device?.dispose()
      throw new Error('History host configuration changed while reading. Reopen conversation history.')
    }
    signal?.throwIfAborted()
    const page = device
      ? await this.withDeviceHistory(device, reader => reader.sessionHistoryPage(control.agentSessionId,
        { ...request, signal: device.closed }))
      : await host.client.sessionHistoryPage(control.agentSessionId,
        { ...request, ...executor, ...(signal && host.config.kind === 'ssh' ? { signal } : {}) })
    if (this.hosts.get(control.hostId) !== host) {
      throw new Error('History host configuration changed while reading. Reopen conversation history.')
    }
    if (page.agentSessionId !== control.agentSessionId) {
      throw new Error(`History page belongs to another Session: ${page.agentSessionId}`)
    }
    return page
  }

  async sessionHistoryResource(
    control: SessionHistoryReference,
    input: AgentSessionHistoryResourceRequest,
    config: AppConfig
  ): Promise<AgentSessionHistoryResourceReadResult> {
    if (typeof control.agentSessionId !== 'string' || !control.agentSessionId) throw new Error('Conversation resource requires an Agent Session.')
    if (this.hostReconfigurationReservations.has(control.hostId)) throw new Error(`Runtime host is being reconfigured: ${control.hostId}`)
    const host = this.hosts.get(control.hostId)
    if (!host) throw new Error(`Runtime host is not configured: ${control.hostId}`)
    let executor: Pick<AgentMuxAgentResumeInput, 'commandOverride' | 'args' | 'env'> = {}
    if (host.config.kind !== 'ssh') {
      const descriptor = (await host.client.sessionHistorySources({ agentSessionId: control.agentSessionId })).find(entry => entry.agentSessionId === control.agentSessionId)
      if (!descriptor?.history) throw new Error('No native history locator was retained for this Session.')
      executor = this.sessionHistoryExecutorOptions(control.hostId, host.client, config, descriptor.history)
    }
    // Renderer supplies a recorded locator, never an invocation or an arbitrary file read.
    if (this.hosts.get(control.hostId) !== host) throw new Error('History host configuration changed while reading. Reopen conversation history.')
    const request = {
      source: input.source, recordId: input.recordId, partIndex: input.partIndex, expectedReference: input.expectedReference,
      ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
      ...(input.offsetBytes === undefined ? {} : { offsetBytes: input.offsetBytes }),
      ...(input.maxBytes === undefined ? {} : { maxBytes: input.maxBytes }),
      ...(input.representation === undefined ? {} : { representation: input.representation })
    }
    const { hostId: _hostId, ...result } = await this.readSessionRecord(control, 'agent.history.resource',
      { ...request, hostId: 'local', agentSessionId: control.agentSessionId }, undefined,
      async (client, attempt) => ({ hostId: 'local', ...await client.sessionHistoryResource(control.agentSessionId,
        { ...request, ...executor, ...(attempt ? { signal: attempt } : {}) }) }))
    return result
  }

  async observeSessionHistory(
    control: SessionHistoryReference,
    listener: (observation: AgentSessionHistoryObservation) => void,
    config: AppConfig,
    signal: AbortSignal
  ): Promise<AgentSessionHistoryObservationHandle> {
    signal.throwIfAborted()
    if (typeof control.agentSessionId !== 'string' || !control.agentSessionId) throw new Error('History observation requires an Agent Session.')
    const host = this.hosts.get(control.hostId)
    if (!host) throw new Error(`History host is not configured: ${control.hostId}`)
    const controller = new AbortController()
    let handle: AgentSessionHistoryObservationHandle | undefined
    let device: Awaited<ReturnType<RuntimeController['connectConfiguredConversation']>>
    let history: Awaited<ReturnType<typeof connectHostedHistoryReader>> | undefined
    let disposed = false
    const dispose = (): void => {
      if (disposed) return
      disposed = true
      controller.abort(signal.reason ?? new Error('History observation owner was released.'))
      handle?.dispose()
      if (history) void history.dispose().catch(error => console.warn('Could not release the original history reader.', error))
      device?.dispose()
      signal.removeEventListener('abort', dispose)
      host.historyObservationDisposers.delete(retire)
    }
    const retire = (): void => {
      try {
        listener({ kind: 'unavailable', agentSessionId: control.agentSessionId,
          code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED',
          message: 'History host configuration changed. The current window is kept; refresh its source.' })
      } catch {
        // A readonly Consumer cannot veto replacing or disposing its Host.
      } finally { dispose() }
    }
    host.historyObservationDisposers.add(retire)
    signal.addEventListener('abort', dispose, { once: true })
    try {
      let executor: Pick<AgentMuxAgentResumeInput, 'commandOverride' | 'args' | 'env'> = {}
      if (host.config.kind !== 'ssh') {
        const descriptor = (await host.client.sessionHistorySources({ agentSessionId: control.agentSessionId, signal: controller.signal })).find(entry => entry.agentSessionId === control.agentSessionId)
        controller.signal.throwIfAborted()
        if (!descriptor?.history) throw new Error('No native history locator was retained for this Session.')
        executor = this.sessionHistoryExecutorOptions(control.hostId, host.client, config, descriptor.history)
      }
      controller.signal.throwIfAborted()
      const receive = (observation: AgentSessionHistoryObservation) => {
        if (!disposed) listener(observation)
      }
      if (host.config.kind === 'ssh') device = await this.connectConfiguredConversation(control.hostId, controller.signal)
      if (device) {
        history = await connectHostedHistoryReader(device)
        if (disposed) { await history.dispose(); controller.signal.throwIfAborted() }
        device.assertCurrent()
        const acquired = await history.observeSessionHistory(control.agentSessionId, receive, { signal: controller.signal })
        handle = acquired
        if (acquired.closed.aborted) dispose()
        else acquired.closed.addEventListener('abort', dispose, { once: true })
      } else {
        controller.signal.throwIfAborted()
        handle = await host.client.observeSessionHistory(control.agentSessionId, receive, { ...executor, signal: controller.signal })
      }
      if (disposed || this.hosts.get(control.hostId) !== host) {
        handle.dispose()
        controller.signal.throwIfAborted()
        throw new Error('History host configuration changed while observing its source.')
      }
      return { source: handle.source, dispose }
    } catch (error) { dispose(); throw error }
  }

  async inspectToolkitCreation(prepared: ToolkitCreationTarget, includeRetirementBlocker?: true) {
    return await this.toolkitCreationReceipt(prepared, undefined, includeRetirementBlocker)
  }

  async retireToolkitTuiCreation(prepared: import('@agentmux/core').AgentMuxPreparedTerminal, runtimeId: string) {
    return await this.toolkitCreationReceipt(prepared, runtimeId)
  }

  private async toolkitCreationReceipt(prepared: ToolkitCreationTarget, runtimeId?: string, includeRetirementBlocker?: true) {
    const client = this.configuredClient('local')
    // The existing owner may check or retire this key without starting an unavailable Runtime.
    const target = { hostId: 'local', operationId: prepared.createOperationId }
    const receipt = runtimeId === undefined ? await client.inspectTerminalCreation({ ...target, ...(includeRetirementBlocker ? { includeRetirementBlocker } : {}) })
      : await client.retireTerminalCreation({ ...target, runtimeId })
    if (this.configuredClient('local') !== client) throw new AgentMuxError('The original Toolkit Host changed during the launch check.', 'RUNTIME_OWNER_MISMATCH')
    if (receipt.hostId !== 'local' || receipt.operationId !== prepared.createOperationId || receipt.admission && receipt.admission.workspacePath !== prepared.workspacePath) {
      throw new AgentMuxError('The launch observation belongs to another Tool request.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (runtimeId !== undefined && receipt.admission?.runtime.runtimeId !== runtimeId) {
      throw new AgentMuxError('The retirement receipt belongs to another persistent Runtime.', 'RUNTIME_OWNER_MISMATCH')
    }
    return receipt
  }

  async toolkitRunPort(): Promise<ToolkitRunPort> {
    const hostId = 'local'
    const client = await this.connectedClient(hostId, 'runtime')
    return {
      prepare: async input => await client.prepareTerminal(input),
      createPrepared: async input => await this.trackHostOperation(hostId, async () => await client.createPreparedTerminal(input)),
      create: async (input, onEvent, output = 'raw') => await this.trackHostOperation(hostId, async () => {
        const run = await client.createTerminal(input)
        if (output === 'raw') this.toolkitRuns.set(terminalInputKey(hostId, run.runId), onEvent)
        return run
      }),
      observe: (ref, onEvent) => {
        const key = terminalInputKey(hostId, ref.runId)
        let listeners = this.toolkitRunObservers.get(key)
        if (!listeners) this.toolkitRunObservers.set(key, listeners = new Set())
        listeners.add(onEvent)
        return () => {
          listeners.delete(onEvent)
          if (!listeners.size) this.toolkitRunObservers.delete(key)
        }
      },
      attach: async (ref, afterByte, onEvent) => {
        if (onEvent) this.toolkitRuns.set(terminalInputKey(hostId, ref.runId), onEvent)
        return await client.attachTerminal(ref.runId, afterByte, 'raw')
      },
      replay: async (ref, afterByte) => await client.readRunReplay(ref, afterByte, 'raw'),
      status: async ref => (await client.runtimeSubject({ kind: 'terminal-run', runId: ref.runId })).run,
      confirmRemoved: async (ref, createOperationId, cause) => {
        if (!(cause instanceof AgentMuxError) || cause.code !== 'CTXMUX_run_not_found') return false
        const { admission } = await client.inspectTerminalCreation({ hostId, operationId: createOperationId })
        const observed = admission?.observation.runtime
        if (!observed || admission?.phase !== 'published' || admission.run?.runId !== ref.runId ||
            admission.observation.availability !== 'not-observed' || observed.runtimeId !== admission.runtime.runtimeId) return false

        try {
          await client.runtimeSubject({ kind: 'terminal-run', runId: ref.runId })
          return false
        } catch (error) {
          if (!(error instanceof AgentMuxError) || error.code !== 'CTXMUX_run_not_found') throw error
        }
        const current = await client.terminalCreationRuntimeIdentity()
        if (this.configuredClient(hostId) !== client || current.runtimeId !== observed.runtimeId ||
            current.instanceId !== observed.instanceId) return false
        this.toolkitRuns.delete(terminalInputKey(hostId, ref.runId))
        return true
      },
      release: async ref => await client.releaseRunAttachment(ref),
      stop: async ref => await client.stopTerminal(ref),
      remove: async ref => {
        await client.removeTerminal(ref)
        this.toolkitRuns.delete(terminalInputKey(hostId, ref.runId))
      }
    }
  }

  async launchTerminal(request: TerminalLaunchInput, config: AppConfig): Promise<SessionSnapshot> {
    return await this.trackHostOperation(request.hostId, async () => {
      const client = await this.connectedClient(request.hostId, 'runtime')
      const run = await client.createTerminal({
        createOperationId: request.createOperationId ?? mintObjectId(),
        workspacePath: request.workspacePath,
        ...(request.shellCommand === undefined
          ? {}
          : {
              command: '/bin/sh',
              args: ['-lc', request.shellCommand]
            }),
        ...(request.cols === undefined ? {} : { cols: request.cols }),
        ...(request.rows === undefined ? {} : { rows: request.rows })
      })
      return await this.sessionByTarget(
        client,
        { kind: 'terminal-run', runId: run.runId },
        config,
        run
      )
    })
  }

  async attachSession(
    webContentsId: number,
    control: SessionControl,
    afterByte: number,
    config: AppConfig,
    refresh?: { attachmentId: string | null; shared: SessionAttachmentRefresh },
    reading?: unknown
  ): Promise<SessionAttachResult> {
    const view = reading === undefined ? 'terminal' : parseTerminalAttachmentRequest(reading)
    if (view === 'raw' || view === 'terminal' && reading !== undefined)
      throw new AgentMuxError('Expected a terminal reading request for this Region.', 'INVALID_CONTROL_REQUEST')
    if ('run' in control && this.toolkitRuns.has(terminalInputKey(control.hostId, control.run.runId))) {
      throw new AgentMuxError('Toolkit owns this raw Attachment.', 'RUN_KIND_MISMATCH')
    }
    const key = sessionAttachmentKey(control)
    const rendererGeneration = this.rendererGenerations.get(webContentsId) ?? 0
    return await this.serializeSessionAttachment(key, async () => {
      const client = await this.connectedClient(control.hostId, 'runtime')
      const existing = this.sessionAttachmentOwners.get(key)
      const identity = sessionControlIdentity(control)
      if (refresh?.attachmentId) this.requireSessionAttachmentLease(webContentsId, refresh.attachmentId, key)
      if (existing && existing.controlIdentity !== identity) {
        throw new Error('A Session Attachment owner already exists for this exact Run identity.')
      }
      let retainedRun: { runId: string } | null = null
      try {
        // A new Region can join the live stream, never another Region's reading cut.
        // Replacing a healthy stream here could skip output still in flight to its readers.
        const joinLive = existing && !existing.unavailable && refresh?.attachmentId === null && !refresh.shared.attachment
        const shared = joinLive ? undefined : refresh?.shared
        const refreshed = shared
          ? await (shared.attachment ??= client.refreshRunAttachment(control.run, shared.afterByte, view))
          : undefined
        if (refreshed && !existing) retainedRun = refreshed.run
        if (refreshed && refreshed.run.runId !== control.run.runId) {
          throw new Error('The shared refresh returned a different exact Run.')
        }
        const attached = refreshed && shared?.afterByte === afterByte ? refreshed : existing
          ? await client.readRunReplay(control.run, afterByte, view)
          : control.kind === 'agent'
            ? (await client.reattachAgent(control.agentSessionId, afterByte, view)).attachment
            : await client.attachTerminal(control.runId, afterByte, view)
        if (!existing) retainedRun = attached.run
        if (attached.run.runId !== control.run.runId) {
          throw new Error('The Session control changed before its exact Run Attachment was established.')
        }
        const session = await this.sessionByTarget(
          client,
          control.kind === 'agent'
            ? { kind: 'agent-session', agentSessionId: control.agentSessionId }
            : { kind: 'terminal-run', runId: control.runId },
          config,
          attached.run
        )
        if ((this.rendererGenerations.get(webContentsId) ?? 0) !== rendererGeneration) {
          throw new Error('The Desktop Renderer changed before its Session Attachment was delivered.')
        }
        if (existing?.unavailable && !refreshed) {
          throw new AgentMuxError('Replay alone cannot restore live output.', 'RUNTIME_ATTACHMENT_UNAVAILABLE')
        }
        const attachmentId = refresh?.attachmentId ?? mintObjectId()
        if (refresh?.attachmentId) this.requireSessionAttachmentLease(webContentsId, refresh.attachmentId, key)
        const owner = existing ?? { control, controlIdentity: identity, attachmentIds: new Set<string>() }
        owner.attachmentIds.add(attachmentId)
        this.sessionAttachmentOwners.set(key, owner)
        this.sessionAttachmentLeases.set(attachmentId, { key, webContentsId })
        retainedRun = null
        return {
          attachmentId,
          session,
          currentSize: attached.run.cols === null || attached.run.rows === null
            ? null
            : { cols: attached.run.cols, rows: attached.run.rows },
          replay: projectDesktopReplay(attached.replay),
          gap: attached.gap,
          terminal: attached.terminal,
          resizeRevision: attached.resizeRevision
        }
      } catch (error) {
        if (retainedRun) {
          try {
            await client.releaseRunAttachment(retainedRun)
          } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], 'Session Attachment establishment and rollback failed.')
          }
        }
        throw error
      }
    })
  }

  /** Reopen the shared Core observation, retaining every Region's original lease. */
  async refreshSessionAttachment(webContentsId: number, control: SessionControl,
    attachmentId: string | null, afterByte: number, config: AppConfig, reading?: unknown): Promise<SessionAttachResult> {
    // A retry before acquiring a lease must repair the Core observation, but its
    // reading cut (and any rejection of that cut) belongs only to this Region.
    if (reading !== undefined) {
      if (attachmentId !== null) throw new AgentMuxError('A reading request requires a new Region lease.', 'INVALID_CONTROL_REQUEST')
      return await this.attachSession(webContentsId, control, afterByte, config, { attachmentId, shared: { afterByte } }, reading)
    }
    const key = sessionAttachmentKey(control)
    if (attachmentId) this.requireSessionAttachmentLease(webContentsId, attachmentId, key)
    const owner = this.sessionAttachmentOwners.get(key)
    if (owner && owner.controlIdentity !== sessionControlIdentity(control)) throw new Error('Attachment refresh belongs to another Session.')
    const refresh = owner?.refresh ?? { afterByte }
    if (owner) owner.refresh = refresh
    try {
      return await this.attachSession(webContentsId, control, afterByte, config, { attachmentId, shared: refresh })
    } finally {
      if (owner?.refresh === refresh) delete owner.refresh
    }
  }

  private requireSessionAttachmentLease(webContentsId: number, attachmentId: string, key: string): void {
    const lease = this.sessionAttachmentLeases.get(attachmentId)
    if (!lease || lease.webContentsId !== webContentsId || lease.key !== key ||
      !this.sessionAttachmentOwners.get(key)?.attachmentIds.has(attachmentId)) {
      throw new Error('Attachment refresh requires this exact Session and Desktop client lease.')
    }
  }

  async readSessionReplay(webContentsId: number, attachmentId: string, afterByte: number, throughByte?: number): Promise<SessionReplayResult> {
    const lease = this.sessionAttachmentLeases.get(attachmentId)
    if (!lease || lease.webContentsId !== webContentsId) {
      throw new Error('Retained history requires this Desktop client’s Session Attachment lease.')
    }
    const owner = this.sessionAttachmentOwners.get(lease.key)
    if (!owner || !owner.attachmentIds.has(attachmentId)) {
      throw new Error('The Session Attachment owner is no longer available.')
    }
    if (this.sessionReplayReads.has(attachmentId)) {
      throw new Error('A retained history read for this Attachment is still pending. Live input remains available.')
    }
    const read = (async (): Promise<SessionReplayResult> => {
      const client = await this.connectedClient(owner.control.hostId, 'runtime')
      return await readDesktopReplay(client, owner.control.run, afterByte, throughByte)
    })()
    this.sessionReplayReads.set(attachmentId, read)
    try { return await read }
    finally {
      if (this.sessionReplayReads.get(attachmentId) === read) this.sessionReplayReads.delete(attachmentId)
    }
  }

  async detachSession(webContentsId: number, attachmentId: string): Promise<void> {
    const lease = this.sessionAttachmentLeases.get(attachmentId)
    if (!lease) return
    if (lease.webContentsId !== webContentsId) {
      throw new Error('The Session Attachment lease belongs to a different Desktop client.')
    }
    await this.serializeSessionAttachment(lease.key, async () => {
      const currentLease = this.sessionAttachmentLeases.get(attachmentId)
      if (!currentLease) return
      if (currentLease.webContentsId !== webContentsId) {
        throw new Error('The Session Attachment lease owner changed before release.')
      }
      const owner = this.sessionAttachmentOwners.get(currentLease.key)
      if (!owner) {
        this.sessionAttachmentLeases.delete(attachmentId)
        return
      }
      if (owner.attachmentIds.size > 1) {
        owner.attachmentIds.delete(attachmentId)
        this.sessionAttachmentLeases.delete(attachmentId)
        return
      }
      await (await this.connectedClient(owner.control.hostId, 'runtime')).releaseRunAttachment(owner.control.run)
      owner.attachmentIds.delete(attachmentId)
      this.sessionAttachmentLeases.delete(attachmentId)
      this.sessionAttachmentOwners.delete(currentLease.key)
    })
  }

  async resizeSessionAttachment(
    webContentsId: number,
    attachmentId: string,
    cols: number,
    rows: number
  ): Promise<{ cols: number; rows: number } | null> {
    const lease = this.sessionAttachmentLeases.get(attachmentId)
    if (!lease) return null
    if (lease.webContentsId !== webContentsId) {
      throw new Error('The Session Attachment lease belongs to a different Desktop client.')
    }
    return await this.serializeSessionAttachment(lease.key, async () => {
      const currentLease = this.sessionAttachmentLeases.get(attachmentId)
      if (!currentLease) return null
      if (currentLease.webContentsId !== webContentsId || currentLease.key !== lease.key) {
        throw new Error('The Session Attachment lease owner changed before resize.')
      }
      const owner = this.sessionAttachmentOwners.get(lease.key)
      if (!owner?.attachmentIds.has(attachmentId)) return null
      const client = await this.connectedClient(owner.control.hostId, 'runtime')
      const applied = owner.control.kind === 'agent'
        ? await client.resizeAgent(
          owner.control.agentSessionId,
          owner.control.run,
          cols,
          rows
        )
        : await client.resizeTerminal(owner.control.run, cols, rows)
      return { cols: applied.cols, rows: applied.rows }
    })
  }

  async write(control: SessionControl, data: AgentMuxRunInputData, source: AgentMuxAgentWriteInput['source'],
    observation?: InputObservationReference, sender?: InputPerformanceSender,
    mouseReport = source === 'user' && isTerminalMouseReportPayload(data)): Promise<void> {
    return await this.trackHostOperation(control.hostId, async () => {
      const parent = readInputObservation(observation)
      const diagnostic = this.inputPerformance.begin({ sessionId: control.kind === 'agent' ? control.agentSessionId : null,
        hostId: control.hostId, runId: control.run.runId, kind: source === 'terminal-protocol' ? 'protocol' : mouseReport ? 'mouse' : 'user',
        bytes: typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength, parent, sender: sender ?? null, stage: 'received' })
      let client: AgentMuxClient | undefined
      try {
        client = await diagnostic.measure('connected-client', () => this.connectedClient(control.hostId, 'raw-input'))
        // Hosted Agent execution identity is observed at its Host after preparation,
        // not from this consumer's potentially older Native observation.
        if (!('runtimeOwnerIdentity' in client)) {
          try { diagnostic.executionOwner(client.runtimeIdentity().instanceId) } catch { /* Diagnostic identity is optional. */ }
        }
        const inputClient = client
        await diagnostic.measure('host-call', () => control.kind === 'agent' ? inputClient.writeAgent({
          agentSessionId: control.agentSessionId, expectedRun: control.run, data, source, ...(parent ? { observation: parent } : {})
        }).then(() => {}) : inputClient.writeTerminalBytes(control.run, data, parent ?? undefined).then(() => {}))
        this.observeInputHost(control, client)
        diagnostic.stage('reply-ready'); diagnostic.settle(true)
      } catch (error) { this.observeInputHost(control, client, { error }); diagnostic.settle(false); throw error }
    })
  }

  async paste(control: SessionControl, text: string, terminalData: string,
    observation?: InputObservationReference, sender?: InputPerformanceSender): Promise<void> {
    return await this.trackHostOperation(control.hostId, async () => {
      const parent = readInputObservation(observation)
      const diagnostic = this.inputPerformance.begin({ sessionId: control.kind === 'agent' ? control.agentSessionId : null,
        hostId: control.hostId, runId: control.run.runId, kind: 'paste', bytes: Buffer.byteLength(terminalData), parent,
        sender: sender ?? null, stage: 'received' })
      let client: AgentMuxClient | undefined
      try {
        client = await diagnostic.measure('connected-client', () => this.connectedClient(control.hostId, 'raw-input'))
        if (!('runtimeOwnerIdentity' in client)) {
          try { diagnostic.executionOwner(client.runtimeIdentity().instanceId) } catch { /* Diagnostic identity is optional. */ }
        }
        const inputClient = client
        await diagnostic.measure('host-call', () => control.kind === 'agent' ? inputClient.pasteAgent({ agentSessionId: control.agentSessionId,
          expectedRun: control.run, text, terminalData, ...(parent ? { observation: parent } : {}) }).then(() => {})
          : inputClient.writeTerminalBytes(control.run, terminalData, parent ?? undefined).then(() => {}))
        this.observeInputHost(control, client)
        diagnostic.stage('reply-ready'); diagnostic.settle(true)
      } catch (error) { this.observeInputHost(control, client, { error }); diagnostic.settle(false); throw error }
    })
  }

  private observeInputHost(control: SessionControl, client: AgentMuxClient | undefined, failure?: { error: unknown }): void {
    if (!client || !('runtimeOwnerIdentity' in client) || this.hosts.get(control.hostId)?.client !== client) return
    const step = 'Confirming input Host'
    // Discovery itself marks its original owner unverified. A business refusal
    // with a freshly confirmed owner is not a connection failure.
    if (failure && runtimeOwner(client)?.availability !== 'connected') {
      this.endpointWarnings.set(control.hostId, endpointWarning(control.hostId, step, failure.error))
    } else if (!failure && runtimeOwner(client)?.availability === 'connected' && this.endpointWarnings.get(control.hostId)?.step === step) {
      this.endpointWarnings.delete(control.hostId)
    }
  }

  private async withAgentInputClient<T>(route: ResolvedAgentInputTarget, connected: boolean | 'runtime',
    operation: (client: AgentInputClient) => Promise<T>, connectSignal?: AbortSignal): Promise<T> {
    if (route.kind === 'configured-control') {
      const client = connected === false ? this.configuredClient(route.hostId)
        : await observeProgressRead(connectSignal, () => this.connectedClient(route.hostId, connected === 'runtime' ? 'runtime' : undefined))
      return await operation(client)
    }
    const carrier = await this.originalPort(route.hostId, route.target.target.reference.runtimeId, connectSignal)
    const client = await connectSpaceMember(carrier.retainedRpc, route.target.target)
    let failed = false
    try { return await operation(client) }
    catch (error) { failed = true; throw error }
    finally {
      try { await client.dispose() } catch (error) { if (!failed) throw error }
    }
  }

  /** The original Core decision is a continuation handoff, never a recovery or input ACK. */
  private handoffMoteMainRollover(result: import('@agentmux/core/mote-dialogue').MoteDialogueInputInspection): void {
    if (result.disposition === 'rollover-required' && result.rollover?.status === 'due' && result.rollover.decision) throw Object.assign(
      new AgentMuxError('The original Mote policy requires a new Main period. This Query was not delivered to the previous Main.', 'MOTE_MAIN_ROLLOVER_REQUIRED'),
      { moteMainRollover: result.rollover.decision })
  }

  async submitPrompt(
    control: Extract<SessionControl, { kind: 'agent' }> | AgentInputTarget,
    prompt: string,
    operationId: string,
    condition: AgentPromptInputBinding,
    automation?: { completionId?: string; futureIntent?: { intentId: string; occurrenceAt: number }; inputByte?: number; isCurrent(): boolean; signal: AbortSignal },
    choice?: { focusTask?: import('@agentmux/core/focus-control').AgentMuxFocusTaskReference; allowUncertainTurn?: true; execution?: AgentPromptExecution; preparationRetry?: import('@agentmux/core').AgentPromptPreparationRetryFence; moteSource?: import('@agentmux/core').AgentInputMoteSource; moteMain?: Pick<import('@agentmux/core/mote-dialogue').MoteDialogueInputSubmit, 'target' | 'expectedRoleRevision'> },
    authorHuman?: boolean,
    agentMuxNote?: string,
    sourceChannel: AgentMessageChannel = 'message-tool',
    inputContextCapture?: import('@agentmux/core/agent-input-context-capture').AgentInputContextCaptureReference,
    inputImages?: readonly import('@agentmux/core').AgentInputImageReference[],
    authorProfile?: import('@agentmux/core').AgentPreparedAuthorProfile
  ): Promise<void | AgentInputSubmissionReceipt | import('@agentmux/core').MoteInputSubmissionReference | MoteDialogueInputReference> {
    const route = parseAgentInputTarget(control), capturedCondition = validateAgentPromptInputBinding(condition)
    const agentSessionId = agentInputSessionId(route), run = agentInputRun(route)
    if (choice?.moteMain) {
      if (route.kind !== 'configured-control') throw new AgentMuxError('A Source member cannot replace the original logical Mote Main route.', 'INVALID_AGENT_PROMPT')
      if (automation || authorHuman !== true || run.runId !== capturedCondition.expectedRun.runId) throw new AgentMuxError(
        'This logical main input retains its original human intent, Session and Run.', 'INVALID_AGENT_PROMPT')
      const content = {
        agentSessionId, operationId, prompt, sourceChannel,
        ...(choice.focusTask ? { focusTask: parseFocusTaskReference(choice.focusTask) } : {}),
        ...(choice.allowUncertainTurn ? { allowUncertainTurn: true } : {}),
        ...(choice.moteSource ? { moteSource: choice.moteSource } : {}),
        ...(inputImages?.length ? { inputImages: [...inputImages] } : {}),
        ...(inputContextCapture ? { capturedContext: { reference: inputContextCapture, ...(agentMuxNote === undefined ? {} : { agentMuxNote }) } } : {})
      }
      const input: import('@agentmux/core').AgentInputSubmit = 'admissionIntent' in capturedCondition
        ? { ...content, ...capturedCondition, execution: 'immediate' }
        : { ...content, ...capturedCondition, ...(choice.execution ? { execution: choice.execution } : {}), ...(choice.preparationRetry ? { preparationRetry: choice.preparationRetry } : {}) }
      const result = await this.trackHostOperation(route.hostId, () => this.callOriginalCore(
        choice.moteMain!.target.expectedResource.hostId, 'space.mote.dialogue.input.submit', { ...choice.moteMain!, input }, { transport: 'unix' }))
      this.handoffMoteMainRollover(result)
      if ('admissionIntent' in capturedCondition) {
        if (!result.input) throw new AgentMuxError('The original main input has no confirmed receipt yet. Its role and operation are retained; inspect the original request before sending again.', 'MOTE_MAIN_INPUT_UNCONFIRMED')
        return result.input
      }
      const outcome = agentPromptSubmissionOutcome(result.record)
      if (outcome === 'not-applied') throw new AgentMuxError('The original input owner confirmed that this exact main input was not applied. Keep its original key and explicit retry fence.', 'AGENT_PROMPT_NOT_APPLIED')
      if (!result.route || !result.record || outcome !== 'admitted' && outcome !== 'terminal-confirmed') throw new AgentMuxError(
        'The original exact main input is unconfirmed. Its role, condition and operation are retained; inspect the original request before sending again.', 'MOTE_MAIN_INPUT_UNCONFIRMED')
      return { inputKey: result.route.key, record: result.record, outcome }
    }
    const content = {
      agentSessionId, operationId, prompt,
      ...(choice?.moteSource ? { moteSource: choice.moteSource } : {}),
      ...(agentMuxNote === undefined ? {} : { agentMuxNote }), sourceChannel,
      ...(inputContextCapture ? { inputContextCapture } : {}),
      ...(inputImages?.length ? { inputImages } : {}),
      ...(authorHuman === true ? { authorHuman: true, ...(authorProfile ? { authorProfile } : {}) } : {})
    }
    if ('admissionIntent' in capturedCondition) {
      if (automation || choice?.execution !== 'immediate' || choice.preparationRetry || choice.allowUncertainTurn) throw new AgentMuxError(
        'The original automatic or conditional prompt cannot become a new manual input.', 'INVALID_AGENT_PROMPT')
      if (run.runId !== capturedCondition.expectedRun.runId) throw new AgentMuxError('Prompt intent targets another Run.', 'STALE_AGENT_SESSION')
      return await this.trackHostOperation(route.hostId, async () => await this.withAgentInputClient(route, false,
        async client => await client.submitAgentPrompt({ ...content, ...capturedCondition, execution: 'immediate' })))
    }
    return await this.trackHostOperation(route.hostId, async () => await this.withAgentInputClient(route, true, async client => {
      if (run.runId !== capturedCondition.expectedRun.runId) {
        throw new AgentMuxError('Prompt intent targets another Run.', 'STALE_AGENT_SESSION')
      }
      const status = await observeProgressRead(automation?.signal, () => client.statusAgent(agentSessionId))
      if (status.run.runId !== run.runId) {
        throw new AgentMuxError('Agent Session changed before prompt submission.', 'STALE_AGENT_SESSION')
      }
      if (status.run.state !== 'running') {
        throw new AgentMuxError('Agent Session is not running. Use explicit resume.', 'SESSION_NOT_RUNNING')
      }
      try {
        if (automation && !automation.isCurrent()) {
          throw new AgentMuxError('Automatic delivery was cancelled.', 'AGENT_COMPLETION_CHANGED')
        }
        return await client.submitAgentPrompt({
          ...content,
          ...capturedCondition,
          ...(automation ? { ...(automation.futureIntent ? { expectedFutureIntent: automation.futureIntent } : automation.completionId === undefined ? {} : { expectedCompletionId: automation.completionId }), ...(automation.inputByte === undefined ? {} : { expectedInputByte: automation.inputByte }), signal: automation.signal } : {}),
          ...(choice?.allowUncertainTurn === true && !automation ? { allowUncertainTurn: true } : {}),
          ...(!automation && choice?.execution !== undefined ? { execution: choice.execution } : {}),
          ...(!automation && choice?.preparationRetry ? { preparationRetry: choice.preparationRetry } : {})
        })
      } catch (error) {
        // A process can exit in the small window after the first status check. Re-read the same
        // authoritative Run before translating a readiness error so a stopped Agent is never told to
        // keep waiting for an observation that can no longer arrive.
        let runState: 'running' | 'ended' | undefined
        if (error instanceof AgentMuxError && (
          error.code === 'AGENT_PROMPT_SUBMISSION_BUSY'
        )) {
          try {
            const latest = await observeProgressRead(automation?.signal, () => client.statusAgent(agentSessionId))
            if (latest.run.runId === run.runId) {
              if (latest.run.state !== 'running') runState = 'ended'

            }
          } catch {
            // Keep the original fail-closed error when the follow-up observation is unavailable.
          }
        }
        throw humanizePromptDeliveryError(error, {
          ...(runState ? { runState } : {})
        })
      }
    }, automation?.signal))
  }

  async replyQuestion(control: AgentSessionControl, input: SessionQuestionReplyInput, config: AppConfig): Promise<AgentSessionQuestionReplyReceipt> {
    const condition = validateAgentPromptCondition(input)
    const hostId = control.hostId, agentSessionId = control.agentSessionId
    if (control.run.runId !== condition.expectedRun.runId) throw new AgentMuxError('Question reply targets another Run.', 'STALE_AGENT_SESSION')
    const original = { source: { ...input.source }, turnId: input.turnId, recordId: input.recordId,
      ...(input.moteSource ? { moteSource: input.moteSource } : {}),
      answers: input.answers.map(answer => ({ ...answer })), operationId: input.operationId,
      ...(input.allowUncertainTurn === undefined ? {} : { allowUncertainTurn: input.allowUncertainTurn }) }
    return await this.trackHostOperation(hostId, async () => {
      const client = await this.connectedClient(hostId)
      const executor = this.sessionExecutorOptions(hostId, client, config, client.agentSession(agentSessionId))
      return await client.replySessionQuestion({ ...condition, ...original, agentSessionId,
        ...executor,
        authorHuman: true, sourceChannel: 'question-reply' })
    })
  }

  private assertInputControl(control: AgentSessionControl | AgentInputTarget, key: import('@agentmux/core').AgentPromptInputKey): ResolvedAgentInputTarget {
    const route = parseAgentInputTarget(control)
    if (agentInputSessionId(route) !== key.agentSessionId || agentInputRun(route).runId !== key.expectedRun.runId) throw new AgentMuxError(
      'The original input control names another Session or Run.', 'STALE_AGENT_SESSION')
    return route
  }
  /** Read the original journal across its Runs; reading never starts or rejoins an input. */
  async inputMailbox(control: SessionHistoryReference, options: Omit<import('@agentmux/core/agent-input-mailbox').AgentInputMailboxRead, 'agentSessionId'> = {}) {
    const client = this.configuredClient(control.hostId)
    const { hostId: _route, ...page } = await readRoutedInputMailbox({ ...options, hostId: control.hostId, agentSessionId: control.agentSessionId },
      input => client.readAgentInputMailbox(input))
    if (this.configuredClient(control.hostId) !== client) throw new AgentMuxError('The original mailbox Host changed during reading. Its records are retained.', 'CONTROL_UNAVAILABLE')
    return page
  }
  async inspectMoteInput(control: SessionHistoryReference, observationId: string) {
    return await this.configuredClient(control.hostId).inspectMoteInput({agentSessionId:control.agentSessionId,observationId})
  }
  async inspectInput(control: AgentSessionControl | AgentInputTarget, key: import('@agentmux/core').AgentPromptInputKey, inspectNativeAdoption?: true) {
    const route = this.assertInputControl(control, key)
    return await this.withAgentInputClient(route, false, async client => await client.inspectAgentInput({ key, ...(inspectNativeAdoption === true ? { inspectNativeAdoption } : {}) }))
  }
  async inspectSubmission(control: AgentSessionControl | AgentInputTarget, key: import('@agentmux/core').AgentPromptInputKey) {
    const route = this.assertInputControl(control, key)
    return await this.withAgentInputClient(route, false, async client => await client.inspectAgentPromptSubmission(key))
  }
  async stopInputWaiting(control: AgentSessionControl | AgentInputTarget, ref: import('@agentmux/core').AgentInputWaitRef, cancelOperationId: string) {
    const route = this.assertInputControl(control, ref.key)
    return await this.withAgentInputClient(route, false, async client => await client.stopAgentInputWaiting({ ref, cancelOperationId }))
  }
  async rejoinInputWaiting(control: AgentSessionControl | AgentInputTarget, ref: import('@agentmux/core').AgentInputWaitRef, scope?: 'wake-only') {
    const route = this.assertInputControl(control, ref.key)
    return await this.trackHostOperation(route.hostId, async () => await this.withAgentInputClient(route, false,
      async client => await client.rejoinAgentInputWaiting({ ref, ...(scope === undefined ? {} : { scope }) })))
  }

  async respondInteraction(
    control: Extract<SessionControl, { kind: 'agent' }>,
    response: AgentMuxInteractionResponse,
    intent: import('@agentmux/core').AgentMuxInteractionOperationIntent & { moteSource?: import('@agentmux/core').AgentInputMoteSource }
  ): Promise<import('../shared/contracts').DesktopInteractionResponse> {
    let client: AgentMuxClient
    try { client = this.configuredClient(control.hostId) }
    catch (error) {
      return { delivery: 'not-dispatched', operationId: intent.operationId, issue: error instanceof Error ? error.message : String(error) }
    }
    return await this.trackHostOperation(control.hostId, async () => {
      return await client.respondAgentInteraction({
        agentSessionId: control.agentSessionId,
        expectedRun: control.run,
        response, ...intent, ...(intent.moteSource ? {authorHuman:true as const} : {})
      })
    })
  }

  async inspectInteraction(control: Extract<SessionControl, { kind: 'agent' }>, operationId: string): Promise<import('@agentmux/core').AgentMuxInteractionOperationReceipt | null> {
    return await this.configuredClient(control.hostId).inspectAgentInteractionOperation({ agentSessionId: control.agentSessionId, operationId })
  }

  async inspectInformation(control: Extract<SessionControl, { kind: 'agent' }>): Promise<import('@agentmux/core').AgentInformationInspection> {
    return await this.trackHostOperation(control.hostId, async () => {
      const client = await this.connectedClient(control.hostId)
      const result = await callOriginalDesktopHost(client, 'agent.information.inspect', { hostId: 'local',
        agentSessionId: control.agentSessionId, expectedRun: control.run }, { transport: 'unix' })
      // The original owner returns its local address; the Desktop consumer uses this exact configured route.
      return { ...result, target: { ...result.target, hostId: control.hostId } }
    })
  }

  async inspectConfiguration(control: Extract<SessionControl, { kind: 'agent' }>, operationId?: string): Promise<import('@agentmux/core').AgentConfigurationInspection> {
    return await this.trackHostOperation(control.hostId, async () => {
      const client = await this.connectedClient(control.hostId)
      const result = await callOriginalDesktopHost(client, 'agent.configuration.inspect', { hostId: 'local',
        agentSessionId: control.agentSessionId, ...(operationId !== undefined ? { operationId } : { expectedRun: control.run }) }, { transport: 'unix' })
      return result.kind === 'configuration' ? { ...result, target: { ...result.target, hostId: control.hostId } }
        : { ...result, operation: result.operation ? { ...result.operation, target: { ...result.operation.target, hostId: control.hostId } } : null }
    })
  }

  async setConfiguration(control: Extract<SessionControl, { kind: 'agent' }>,
    request: import('@agentmux/core').AgentConfigurationSet): Promise<import('@agentmux/core').AgentConfigurationReceipt> {
    const target = request.target
    if (target.hostId !== control.hostId || target.agentSessionId !== control.agentSessionId || target.expectedRun.runId !== control.run.runId) {
      throw new AgentMuxError('Keep the original configuration Host, Session and Run.', 'INVALID_CONTROL_REQUEST', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
    }
    return await this.trackHostOperation(control.hostId, async () => {
      const client = await this.connectedClient(control.hostId)
      const receipt = await callOriginalDesktopHost(client, 'agent.configuration.set', { ...request, target: { ...target, hostId: 'local' } }, { transport: 'unix' })
      return { ...receipt, target: { ...receipt.target, hostId: control.hostId } }
    })
  }

  async setPosture(
    control: Extract<SessionControl, { kind: 'agent' }>, { providerId, ...choice }: import('@agentmux/core').PostureChoice,
    operationId: string, action: 'apply' | 'inspect'
  ): Promise<import('../shared/contracts').DesktopPostureResult> {
    return await this.trackHostOperation(control.hostId, async () => {
      const client = await this.connectedClient(control.hostId)
      if (action === 'inspect') {
        const original = await callOriginalDesktopHost(client, 'agent.posture.inspect', { hostId: 'local', agentSessionId: control.agentSessionId, operationId }, { transport: 'unix' })
        return original.kind === 'operation' ? original.operation : null
      }
      if (action !== 'apply') throw new AgentMuxError('Choose whether to apply or inspect the original posture operation.', 'INVALID_CONTROL_REQUEST')
      const observed = await callOriginalDesktopHost(client, 'agent.posture.inspect', { hostId: 'local', agentSessionId: control.agentSessionId, expectedRun: control.run }, { transport: 'unix' })
      if (observed.kind !== 'declaration')
        throw new AgentMuxError('The original Provider declares no addressable posture intent.', 'STALE_POSTURE_CONTROL')
      try {
        return await callOriginalDesktopHost(client, 'agent.posture.set', {
          target: { hostId: 'local', runtimeId: observed.target.runtimeId,
            agentSessionId: control.agentSessionId, expectedRun: control.run, providerId }, operationId, ...choice
        }, { transport: 'unix' })
      } catch (error) {
        if (!(error instanceof AgentMuxError) || error.code !== 'STALE_POSTURE_CONTROL') throw error
        const latest = await callOriginalDesktopHost(client, 'agent.provider.ls', { hostId: 'local' }, {}).catch(() => null)
        const catalog = this.hosts.get(control.hostId)?.client === client ? latest?.catalog ?? null : null
        return { kind: 'declaration-changed', catalog }
      }
    })
  }

  async reopenRetiredSession(
    reference: SessionHistoryReference,
    expectedRetiredAt: number,
    operationId: string,
    config: AppConfig
  ): Promise<SessionSnapshot> {
    return await this.trackHostOperation(reference.hostId, async () => {
      let dispatched = false
      try {
      const client = await this.connectedClient(reference.hostId)
      const descriptor = (await client.sessionHistorySources({ agentSessionId: reference.agentSessionId })).find(entry =>
        entry.agentSessionId === reference.agentSessionId)
      if (!descriptor || descriptor.state !== 'retired' || descriptor.retiredAt !== expectedRetiredAt || !descriptor.history) {
        throw new AgentMuxError('The original Session retirement changed. Read its history again before continuing.', 'STALE_AGENT_SESSION')
      }
      const executor = this.sessionExecutorOptions(reference.hostId, client, config, descriptor.history)
      dispatched = true
      const canonical = await client.reopenAgent({ agentSessionId: reference.agentSessionId, expectedRetiredAt, operationId,
        ...executor })
      if (canonical.agentSessionId !== reference.agentSessionId || canonical.providerId !== descriptor.history.providerId ||
        canonical.executorId !== descriptor.history.executorId || canonical.workspacePath !== descriptor.history.workspacePath ||
        JSON.stringify(canonical.nativeHandle) !== JSON.stringify(descriptor.history.nativeHandle)) {
        throw new AgentMuxError('Continued Session identity is unconfirmed. Read the original Session; no operation was resent.', 'STALE_AGENT_SESSION')
      }
      return await this.sessionByTarget(client, { kind: 'agent-session', agentSessionId: canonical.agentSessionId }, config)
      } catch (error) {
        if (!dispatched) throw new AgentMuxError(error instanceof Error ? error.message : String(error),
          error instanceof AgentMuxError ? error.code : 'SESSION_REOPEN_NOT_APPLIED', undefined,
          { disposition: 'not_applied', confirmedInputBytes: null })
        throw error
      }
    })
  }

  async reconcileRetiredSession(reference: SessionHistoryReference, expectedRetiredAt: number, operationId: string, config: AppConfig): Promise<SessionSnapshot> {
    return await this.trackHostOperation(reference.hostId, async () => {
      const client = await this.connectedClient(reference.hostId)
      const canonical = await client.reconcileAgentReopen({ agentSessionId: reference.agentSessionId, expectedRetiredAt, operationId })
      if (canonical.agentSessionId !== reference.agentSessionId || canonical.hostId !== 'local' || canonical.reopenedFrom?.observedAt !== expectedRetiredAt) {
        throw new AgentMuxError('The original continue result belongs to another Session.', 'STALE_AGENT_SESSION')
      }
      return await this.sessionByTarget(client, { kind: 'agent-session', agentSessionId: canonical.agentSessionId }, config)
    })
  }

  async resumeSession(
    control: Extract<SessionControl, { kind: 'agent' }>,
    prompt: string,
    operationId: string,
    config: AppConfig,
    agentMuxNote?: string,
    inputEpoch?: string
  ): Promise<SessionSnapshot> {
    return await this.trackHostOperation(control.hostId, async () => {
      const client = await this.connectedClient(control.hostId, 'runtime')
      const status = await client.statusAgent(control.agentSessionId)
      if (status.run.runId !== control.run.runId) {
        throw new AgentMuxError('Agent Session changed before explicit resume.', 'STALE_AGENT_SESSION')
      }
      const executor = this.sessionExecutorOptions(control.hostId, client, config, status.session)
      const resumed = await client.resumeAgent({
        agentSessionId: control.agentSessionId,
        operationId,
        prompt,
        ...(inputEpoch === undefined ? {} : { inputEpoch }),
        ...(agentMuxNote === undefined ? {} : { agentMuxNote }),
        ...executor
      })
      if (resumed.agentSessionId !== control.agentSessionId) {
        throw new AgentMuxError('Agent resume returned another Session identity.', 'LAUNCH_RESULT_MISMATCH')
      }
      return await this.sessionByTarget(
        client,
        { kind: 'agent-session', agentSessionId: control.agentSessionId },
        config
      )
    })
  }

  // Request references only. Native state and durable intent/ACK live at original Core.
  private readonly terminalStopRequests = new Map<string, string>()

  /** Freeze only already-known Native owner facts for one explicit close child; never start Native. */
  async prepareWorkbenchCloseTerminal(control: Extract<SessionControl, { kind: 'terminal' }>, operationId: string): Promise<Extract<import('@agentmux/core').TerminalControlRequest, { action: 'terminal-stop' | 'terminal-interrupt' }>> {
    if (control.runId !== control.run.runId) throw new AgentMuxError('The original Terminal control has conflicting Run identities.', 'INVALID_CONTROL_REQUEST')
    const native = await this.configuredClient(control.hostId).terminalCreationRuntimeIdentity()
    return { action: 'terminal-stop', operationId, target: { hostId: control.hostId, runtimeId: native.runtimeId, run: { ...control.run } }, ownerInstanceId: native.instanceId }
  }

  private async terminalControlIntent(control: Extract<SessionControl, { kind: 'terminal' }>, action: 'terminal-stop' | 'terminal-interrupt', operationId: string): Promise<import('@agentmux/core').TerminalControlReceipt> {
    if (control.runId !== control.run.runId) throw new AgentMuxError('The raw Terminal control has conflicting Run identities.', 'INVALID_CONTROL_REQUEST')
    return await this.trackHostOperation(control.hostId, async () => {
      const client = await this.connectedClient(control.hostId, 'raw-input')
      // Read the admitted original first: this path needs no Native activation,
      // current Run or new owner identity merely to return a lost result.
      const original = await callOriginalDesktopHost(client, 'terminal.operation.inspect', { hostId: 'local', run: control.run, operationId }, { transport: 'unix' })
      let receipt = original.operation
      if (receipt && receipt.action !== action) throw new AgentMuxError('The original operation is another raw control action.', 'RUN_CONTROL_OPERATION_CONFLICT')
      if (!receipt) {
        const native = await client.terminalCreationRuntimeIdentity()
        receipt = await callOriginalDesktopHost(client, action === 'terminal-stop' ? 'terminal.stop' : 'terminal.interrupt', {
          target: { hostId: 'local', runtimeId: native.runtimeId, run: { ...control.run } }, ownerInstanceId: native.instanceId, operationId
        }, { transport: 'unix' })
      }
      return receipt
    })
  }

  async interrupt(control: SessionControl | AgentInputTarget): Promise<void> {
    if (control.kind === 'terminal') {
      const receipt = await this.terminalControlIntent(control, 'terminal-interrupt', mintObjectId())
      if (receipt.outcome !== 'applied' || receipt.diskDurability !== 'confirmed') throw new AgentMuxError(
        `Raw Interrupt ${receipt.operationId}: Native outcome ${receipt.outcome}, receipt durability ${receipt.diskDurability}. Read amux terminal operation inspect --host ${control.hostId} --run ${control.run.runId} --operation-id ${receipt.operationId}; this read does not resignal.`, 'TERMINAL_CONTROL_UNCONFIRMED')
      return
    }
    const route = parseAgentInputTarget(control)
    await this.withAgentInputClient(route, 'runtime', async client => { await client.signalAgent(agentInputSessionId(route), agentInputRun(route), 'SIGINT') })
  }

  async observeStorage(control: SessionControl): Promise<import('@agentmux/core').AgentMuxRunStorageObservation> {
    if (control.kind === 'terminal' && control.runId !== control.run.runId) {
      throw Object.assign(new Error('Terminal storage target has conflicting Run identities.'), { code: 'INVALID_CONTROL_REQUEST' })
    }
    const client = await this.connectedClient(control.hostId, 'runtime')
    if (control.kind === 'agent') {
      // Confirm original Session/Run binding without changing lifecycle or opening an attachment.
      const original = client.agentSession(control.agentSessionId)
      if (original.run.runId !== control.run.runId) {
        throw Object.assign(new Error('Session changed before storage observation. Refresh the original Session.'), { code: 'STALE_AGENT_SESSION_BINDING' })
      }
    }
    const run = control.kind === 'agent' ? control.run : { runId: control.runId }
    const result = await client.observeRunStorage(run)
    return { ...result, runtime: { ...result.runtime, hostId: control.hostId } }
  }

  async refresh(control: SessionControl, config: AppConfig): Promise<SessionSnapshot> {
    const client = await this.connectedClient(control.hostId)
    // Observation reads the current original Session; mutation/input callers retain their Run fence.
    if (control.kind === 'agent') {
      const original = await client.refreshAgentSession(control.agentSessionId)
      if (original.agentSessionId !== control.agentSessionId) {
        throw new AgentMuxError('Session recheck returned another original owner.', 'STALE_AGENT_SESSION')
      }
    }
    const session = await this.sessionByTarget(
      client,
      control.kind === 'agent'
        ? { kind: 'agent-session', agentSessionId: control.agentSessionId }
        : { kind: 'terminal-run', runId: control.runId },
      config
    )
    if (session.kind !== control.kind || session.control.hostId !== control.hostId ||
      (control.kind === 'agent' ? session.kind !== 'agent' || session.id !== control.agentSessionId ||
        session.control.agentSessionId !== control.agentSessionId : session.control.run.runId !== control.run.runId)) {
      throw new AgentMuxError('Session recheck returned another original owner.', 'STALE_AGENT_SESSION')
    }
    return session
  }

  async confirmNativeSession(control: AgentSessionControl, input: AgentMuxNativeSessionConfirmationInput): Promise<AgentMuxNativeSessionConfirmation> {
    if (control.kind !== 'agent' || control.agentSessionId !== input.agentSessionId || control.run.runId !== input.expectedRun.runId) {
      throw new AgentMuxError('Native confirmation must target this exact Session and Run.', 'STALE_AGENT_SESSION')
    }
    const client = await this.connectedClient(control.hostId)
    return await client.confirmAgentNativeSession(input)
  }

  /** Metadata control returns the original Core receipt even when presentation reads are unavailable. */
  async controlContinuity(hostId: string, input: import('@agentmux/core/agent-session-recovery').AgentMuxContinuityControlInput): Promise<{ hostId: string; result: DesktopContinuityControlResult }> {
    const client = this.configuredClient(hostId)
    const result = await client.controlAgentContinuity(input)
    return { hostId, result: result.state === 'active' ? { ...result, session: projectDesktopRecoverySession(result.session) } : result }
  }

  /**
   * Recovers a session whose authoritative Run is ended or missing.
   *
   * Raw Terminals relaunch with a new identity. Agents delegate the complete attach/resume/
   * unavailable/retired/conflict decision to Core. Transport loss is surfaced unchanged;
   * it never authorizes a retry or Provider resume.
   */
  async recoverSession(
    control: SessionControl,
    config: AppConfig,
    workspacePath?: string,
    operationId: string = mintObjectId(),
    request?: SessionRecoveryRequest
  ): Promise<SessionRecoveryResult> {
    return await this.trackHostOperation(
      control.hostId,
      async () => await this.performRecovery(control, config, workspacePath, operationId, request)
    )
  }

  private async performRecovery(
    control: SessionControl,
    config: AppConfig,
    workspacePath: string | undefined,
    operationId: string,
    request?: SessionRecoveryRequest
  ): Promise<SessionRecoveryResult> {
    const client = await this.connectedClient(control.hostId, 'runtime')
    if (request?.moteMain) {
      if (control.kind !== 'agent' || request.trigger !== 'input' || !request.input) throw new AgentMuxError(
        'The original Mote recovery input and Agent target are required.', 'INVALID_AGENT_PROMPT')
      const original = request.input
      const result = await this.callOriginalCore(request.moteMain.target.expectedResource.hostId, 'space.mote.dialogue.input.submit', {
        ...request.moteMain, recovery: { operationId }, input: {
          ...(request.focusTask ? { focusTask: parseFocusTaskReference(request.focusTask) } : {}),
          agentSessionId: control.agentSessionId, operationId: original.submissionId, prompt: original.prompt,
          expectedRun: control.run, ...(request.inputEpoch === undefined ? {} : { inputEpoch: request.inputEpoch }), admissionIntent: { kind: 'manual-actor' }, execution: 'immediate',
          ...(original.sourceChannel ? { sourceChannel: original.sourceChannel } : {}),
          ...(request.inputImages?.length ? { inputImages: [...request.inputImages] } : {}),
          ...(original.inputContextCapture ? { capturedContext: { reference: original.inputContextCapture,
            ...(original.agentMuxNote === undefined ? {} : { agentMuxNote: original.agentMuxNote }) } } : {})
        }
      }, { transport: 'unix' })
      this.handoffMoteMainRollover(result)
      const recovery = result.recovery
      if (recovery?.kind === 'unavailable' && recovery.reason === 'native-handle-unavailable' &&
          recovery.evidence.kind === 'run-ended' && !recovery.newRun && recovery.launchInput?.state === 'prepared' &&
          !recovery.launchInput.key && !recovery.launchInput.receipt && !result.record && !result.input) {
        return { kind: 'unavailable', agentSessionId: recovery.agentSessionId, previousRun: recovery.previousRun,
          reason: recovery.reason, evidence: recovery.evidence, continuity: projectContinuityOperation(recovery),
          inputFailure: { name: 'AgentMuxError', code: 'AGENT_NATIVE_IDENTITY_UNCONFIRMED',
            message: '主 Agent 已退出，原生续接标识尚未确认。这条消息停在恢复阶段，原文已保留。',
            controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } } }
      }
      if (!recovery || recovery.kind !== 'resumed' || !recovery.newRun) throw new AgentMuxError(
        'The original main recovery input is unconfirmed. Its operation, captured context and source are retained; inspect that original request.', 'MOTE_MAIN_INPUT_UNCONFIRMED')
      const session = await this.sessionByTarget(client, { kind: 'agent-session', agentSessionId: control.agentSessionId }, config)
      if (session.kind !== 'agent' || session.control.hostId !== control.hostId || session.control.agentSessionId !== control.agentSessionId ||
          session.control.run.runId !== recovery.newRun.runId) throw new AgentMuxError('The original recovery Run changed before its result was projected.', 'STALE_AGENT_SESSION')
      // The existing Store consumes this exact Session's original continuity/launch
      // receipt. A new running process alone never confirms input delivery.
      return { kind: 'resumed', session }
    }
    if (control.kind === 'terminal') {
      if (control.runId !== control.run.runId) throw new AgentMuxError('Terminal recovery control refers to different original Runs.', 'TERMINAL_RECOVERY_TARGET_MISMATCH')
      const cwd = workspacePath ?? (await this.sessionByTarget(
        client,
        { kind: 'terminal-run', runId: control.runId },
        config
      )).workspacePath
      const recovery = await client.recoverTerminal({ expectedRun: control.run, operationId, workspacePath: cwd,
        runtimeId: request?.terminal?.runtimeId ?? (await client.terminalCreationRuntimeIdentity()).runtimeId,
        action: request?.terminal?.action ?? (request?.trigger === 'startup' || request?.trigger === 'attachment' ? 'recover' : 'continue') })
      if (recovery.kind === 'pending') return { kind: 'terminal-pending', recovery }
      const run = recovery.run
      return {
        kind: recovery.kind === 'reattachable' ? 'terminal-reattached' : 'terminal-restarted',
        session: await this.sessionByTarget(
          client,
          { kind: 'terminal-run', runId: run.runId },
          config,
          run
        )
      }
    }
    // Target-owned Sessions reattach without a local template or a fresh command probe.
    // Core resolves its own Executor only if Level B recovery needs a new native Run.
    let stored
    try { stored = client.agentSession(control.agentSessionId) } catch { /* Core checks the original target. */ }
    const result = await client.ensureAgentContinuity({
      agentSessionId: control.agentSessionId,
      expectedRun: control.run,
      operationId, ...(request ? { trigger: request.trigger, ...(request.timingOverride ? { timingOverride: request.timingOverride } : {}), ...(request.input ? { input: request.input, ...(request.inputEpoch === undefined ? {} : { inputEpoch: request.inputEpoch }) } : {}) } : {}), ...(config.continuity ? { policy: config.continuity } : {}),
      ...(stored ? this.sessionExecutorOptions(control.hostId, client, config, stored) : {})
    })
    if (result.kind !== 'reattachable' && result.kind !== 'resumed') {
      const { continuity, ...outcome } = result
      return { ...outcome, ...(continuity ? { continuity: projectContinuityOperation(continuity) } : {}) }
    }
    const session = await this.sessionByTarget(client,
      { kind: 'agent-session', agentSessionId: control.agentSessionId }, config)
    if (session.kind !== 'agent' || session.control.hostId !== control.hostId ||
      session.control.agentSessionId !== control.agentSessionId || session.control.run.runId !== result.run.runId) {
      throw new AgentMuxError('The original Core recovery Run changed before its result was projected.', 'STALE_AGENT_SESSION')
    }
    return { kind: result.kind, session }
  }

  async restartSession(
    control: AgentSessionControl, config: AppConfig, operationId: string, observeOnly = false
  ): Promise<import('../shared/contracts.js').SessionRestartResult> {
    return await this.trackHostOperation(control.hostId, async () => {
      const client = observeOnly ? this.configuredClient(control.hostId) : await this.connectedClient(control.hostId, 'runtime')
      const identity = { agentSessionId: control.agentSessionId, expectedRun: control.run, operationId }
      if (!observeOnly) {
        const original = await client.inspectAgentRestart(identity)
        if (original.phase !== 'not-found') await client.restartAgent(identity)
        else {
          const stored = client.agentSession(control.agentSessionId)
          await client.restartAgent({ ...identity, ...this.sessionExecutorOptions(control.hostId, client, config, stored) })
        }
      }
      const inspection = await client.inspectAgentRestart(identity)
      const { session: coreSession, ...receipt } = inspection
      if (observeOnly || !coreSession || receipt.newRun && receipt.newRun.runId !== coreSession.run.runId) return receipt
      // A later unrelated restart cannot replace this original operation's completion receipt.
      const session = await this.sessionByTarget(client, { kind: 'agent-session', agentSessionId: control.agentSessionId }, config).catch(() => undefined)
      if (session?.kind !== 'agent' || session.control.hostId !== control.hostId ||
          session.control.agentSessionId !== control.agentSessionId ||
          session.control.run.runId !== coreSession.run.runId) return receipt
      return { ...receipt, session }
    })
  }

  /** Core can attest the exact Run's retirement even when its Stop operation ID is unknown. */
  async inspectSessionStop(control: AgentSessionControl, operationId?: string): Promise<import('@agentmux/core').AgentMuxAgentStopInspection> {
    return await this.configuredClient(control.hostId).inspectAgentStop({
      agentSessionId: control.agentSessionId, expectedRun: control.run,
      ...(operationId === undefined ? {} : { operationId })
    })
  }

  /**
   * An Agent Stop answers with Core's receipt. The caller's `operationId` is the Stop's identity, so
   * an explicit retry with the same id continues that Stop and `amux agent stop inspect
   * --operation-id` reads it. A failure keeps Core's own error and adds that identity and the stage
   * Core recorded as failed; the failed stage is read from Core's inspect, never guessed.
   */
  async stopSession(control: SessionControl, operationId?: string): Promise<AgentMuxAgentStopReceipt | import('@agentmux/core').TerminalControlReceipt | undefined> {
    if (control.kind === 'terminal') {
      const key = sessionAttachmentKey(control), held = operationId ?? this.terminalStopRequests.get(key) ?? mintObjectId()
      this.terminalStopRequests.set(key, held)
      const receipt = await this.terminalControlIntent(control, 'terminal-stop', held)
      if (['applied', 'no-op'].includes(receipt.outcome)) {
        this.forgetSessionAttachmentOwner(key)
        this.terminalStopRequests.delete(key)
      }
      return { ...receipt, target: { ...receipt.target, hostId: control.hostId } }
    }

    return await this.trackHostOperation(control.hostId, async () => {
      const client = await this.connectedClient(control.hostId, 'runtime')
      try {
        const receipt = await client.stopAgent(control.agentSessionId, control.run, operationId === undefined ? {} : { operationId })
        this.forgetSessionAttachmentOwner(sessionAttachmentKey(control))
        return receipt
      } catch (error) {
        if (!(error instanceof Error) || operationId === undefined) throw error
        // Inspect is read-only; when it is unavailable the original error stays the answer.
        const inspection = await client.inspectAgentStop({ agentSessionId: control.agentSessionId, expectedRun: control.run, operationId })
          .catch(() => undefined)
        throw Object.assign(error, { stopOperationId: operationId,
          ...(inspection?.operationIdMatched && inspection.failure ? { stopStage: inspection.failure.stage } : {}) })
      }
    })
  }

  async dispose(): Promise<void> {
    const hosts = [...this.hosts.entries()]
    for (const [hostId] of hosts) this.hostReconfigurationReservations.add(hostId)
    try {
      // Quit releases this GUI consumer, not the original Core/ctxmux business owner.
      // Cancel its readers first: an admitted create/resume/input may still complete durably
      // after its reply becomes unknown. Host replacement separately requires quiescence.
      // Keep the current host/client projection until every owner has actually been disposed. If
      // cleanup fails, the window can report the failure and retry/recover against still-live
      // owners; clearing the maps first used to leave the reservation set behind and every later
      // attach was rejected as "Host is being reconfigured" forever.
      // Unlike background replacement, quit cancels the client's outstanding
      // RPC observations. A remote release receipt must not hold the GUI open.
      for (const [, host] of hosts) void retireReaders(host)
      await this.meshSpace.dispose()
      await disposePrepared(hosts.map(([id, host]) => ({ id, ...host })))
      this.hosts.clear()
      this.clients.clear()
      this.timelineBodyReaders.clear()
      this.terminalEventReaders.clear()
      this.sessionAttachmentOwners.clear()
      this.sessionAttachmentLeases.clear()
      this.sessionAttachmentTails.clear()
      this.rendererGenerations.clear()
      this.hostSignatures = new Map()
      this.endpointWarnings.clear()
      this.observationWarnings.clear()
      this.terminalColorQueryRemainders.clear()
      this.pendingAgentColorQueryReplies.clear()
      this.readyAgentColorQueryRuns.clear()
      this.resourceSampler.dispose()
      for (const [, host] of hosts) host.unsubscribe()
    } finally {
      // A failed quit/reconfiguration is a workflow error, not a new Runtime fact. Never leave
      // the gate latched across the error path: the next attach or explicit retry must be able to
      // reach the surviving owner and expose the real failure instead.
      for (const [hostId] of hosts) this.hostReconfigurationReservations.delete(hostId)
    }
  }

  private async prepareHost(
    config: HostConfig,
    store: AgentMuxAgentSessionStore = this.agentSessionStore
  ): Promise<PreparedRuntimeHost> {
    const executionHost = createExecutionHost(config)
    let client: AgentMuxClient | null = null
    try {
      client = await this.connectRuntimeClient(config, store)
      return { id: config.id, executionHost, client, config,
        ...('runtimeOwnerIdentity' in client && runtimeOwner(client)?.availability !== 'connected'
          ? { warning: endpointWarning(config.id, RUNTIME_CONNECTION_STEP, new AgentMuxError(
            'The endpoint is connecting. Its existing Sessions remain unverified while other endpoints are available.', 'RUNTIME_UNAVAILABLE')) }
          : {}) }
    } catch (error) {
      const cleanup = await Promise.allSettled([
        client?.dispose() ?? Promise.resolve(),
        executionHost.dispose()
      ])
      const cleanupErrors = cleanup.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
      if (cleanupErrors.length > 0) {
        throw new AggregateError([error, ...cleanupErrors], 'Runtime host preparation and cleanup failed.')
      }
      throw error
    }
  }

  private connectEndpointInBackground(hostId: string, client: AgentMuxClient): void {
    if (this.endpointConnections.has(client) || this.hosts.get(hostId)?.client !== client) return
    const connection = (async () => {
      if ('sessionObservation' in client) this.publish(hostId, { type: 'session-observation-state',
        observation: client.sessionObservation(), evidence: { source: 'agentmux', observedAt: Date.now() } })
      try {
        await client.connect()
        // The Hosted SDK confirms its consumer lease, not completion of Core recovery observation.
        // Only the original Core's current observation event can clear the service window.
        if (this.hosts.get(hostId)?.client !== client) return
      } catch (error) {
        if (this.hosts.get(hostId)?.client !== client) return
        // The Hosted directory owner already publishes its local failure and retry.
        // A failed directory opening is not a control-connection observation.
        if ('sessionObservation' in client) return
        const available = runtimeOwner(client)?.availability === 'connected'
        this.publish(hostId, { type: 'connection-state', state: available ? 'restored' : 'unrecoverable',
          observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' },
          ...(available ? { diagnostic: { code: 'CTXMUX_CONNECTION_OBSERVATION_FAILED',
            message: `${error instanceof Error ? error.message : String(error)}. Original Runtime remains available; retry Session observation.` } } : {}),
          evidence: { source: 'agentmux', observedAt: Date.now() } }, endpointWarning(hostId, available ? 'Observing Runtime' : RUNTIME_CONNECTION_STEP, error))
      }
    })()
    this.endpointConnections.set(client, connection)
    void connection.finally(() => {
      if (this.endpointConnections.get(client) === connection) this.endpointConnections.delete(client)
    })
  }

  private assertLauncherUpdateCurrent(update: NonNullable<RuntimePreparation['launcherUpdates']>[number]): void {
    const host = this.hosts.get(update.config.id)
    if (host?.client !== update.client || this.hostSignatures.get(update.config.id) !== update.expectedSignature ||
      host.config.kind !== 'ssh' || host.config.runtimeId !== update.config.runtimeId) {
      throw new AgentMuxError('The Runtime connection changed while confirming its launcher. Retry the original operation; existing consumers and Runs were retained.', 'RUNTIME_OWNER_CHANGED')
    }
  }

  private async assertConfigurable(retiringHostIds: readonly string[], nextSignatures: ReadonlyMap<string, string>): Promise<void> {
    for (const hostId of retiringHostIds) {
      const host = this.hosts.get(hostId)
      if (!host) continue
      // This local connection draft has no saved binding, adopted Runtime or
      // Session projection. Correcting or removing it must not require the old
      // route to connect first; this says nothing about other work on the remote.
      // Adopted identity, Sessions and original quiescence remain protected.
      if (host.config.kind === 'ssh' && !host.config.runtimeId &&
          runtimeOwner(host.client) === null &&
          ('sessionObservation' in host.client && !host.client.sessionObservation().hasSnapshot || host.client.agentSessions().length === 0)) continue
      await host.client.connect()
      const runs = await host.client.listRuns()
      if (!nextSignatures.has(hostId)) {
        const sessions = await host.client.readAgentSessions()
        if (sessions.length || runs.length) throw new AgentMuxError(
          'Host ' + hostId + ' retains durable Sessions or Runs; its route and all original work were kept.', 'SETTING_RESOURCE_IN_USE')
        // Retirement still owns the original resume/history locator even when
        // current Sessions and physical Runs are empty. A failed read stays unknown.
        const sources = await host.client.sessionHistorySources()
        if (sources.some(source => source.state !== 'deleted')) throw new AgentMuxError(
          'Host ' + hostId + ' retains Session recovery references; its original route was kept.', 'SETTING_RESOURCE_IN_USE')
      }
      if (runs.some(run => run.state === 'running')) {
        throw new Error(`Stop sessions on ${hostId} before changing that host`)
      }
    }
  }

  private async connectedClient(hostId: string, scope: 'runtime' | 'session' | 'raw-input' | 'creation' = 'session'): Promise<AgentMuxClient> {
    const client = this.configuredClient(hostId)
    const signature = this.hostSignatures.get(hostId)
    // Hosted input and creation discover the original control owner and prepare
    // Native in their invocation; the whole-Host event reader is independent.
    // Direct Core clients retain their original connection prerequisites.
    if ((scope === 'raw-input' || scope === 'creation') && 'runtimeOwnerIdentity' in client) return client
    try {
      if (scope === 'runtime' || scope === 'raw-input') await client.connectRuntime()
      else await client.connect()
    } catch (error) {
      if (this.hosts.get(hostId)?.client === client && this.hostSignatures.get(hostId) === signature) {
        this.endpointWarnings.set(hostId, endpointWarning(hostId, RUNTIME_CONNECTION_STEP, error))
      }
      throw error
    }
    return client
  }

  /** Exact Main route for a tool binding; Hosted business invocations own their fence. */
  async executionBindingHost(hostId: string) {
    if (!this.hosts.has(hostId)) throw new AgentMuxError('Execution requires one exact configured Host route.', 'UNKNOWN_HOST')
    const client = await this.connectedClient(hostId, 'creation')
    const identity = await client.agentCreationAuthority()
    return { runtimeId: identity.runtimeId, client }
  }

  /** Durable semantic intake does not require the original Runtime connection. */
  private configuredClient(hostId: string): AgentMuxClient {
    if (this.hostReconfigurationReservations.has(hostId)) {
      throw new AgentMuxError(`Runtime host is being reconfigured: ${hostId}`, 'RUNTIME_HOST_RECONFIGURING')
    }
    const host = this.hosts.get(hostId)
    if (!host) throw new AgentMuxError(`Runtime host is not configured: ${hostId}`, 'UNKNOWN_HOST')
    return host.client
  }

  async openRemoteHostView(hostId: string, expectedRuntimeId?: string, signal?: AbortSignal) {
    if (hostId === 'local' || this.hosts.get(hostId)?.config.kind !== 'ssh') {
      throw new AgentMuxError('Choose a saved remote device in Mesh.', 'UNKNOWN_HOST')
    }
    const client = this.configuredClient(hostId)
    const view = await remoteHostView(client, () => this.hosts.get(hostId)?.client === client && !this.hostReconfigurationReservations.has(hostId), expectedRuntimeId, signal)
    return { ...view, activeTransport: () => {
      const observation = hostTransportSnapshot(client)
      return observation?.state === 'connected' ? observation.transport : null
    } }
  }

  openRemoteRelayViews(signal?: AbortSignal) {
    const client = this.configuredClient('local')
    return remoteRelayHostViews(client, () => this.hosts.get('local')?.client === client && !this.hostReconfigurationReservations.has('local'), signal)
  }

  /** Compare the saved route without starting a new connection. */
  automationOwner(hostId: string, expected: HostConfig) {
    const client = this.configuredClient(hostId)
    if (!sameHostConnectionConfiguration(this.hosts.get(hostId)?.config, expected))
      throw new AgentMuxError('The original Automation connection changed. Refresh the Host.', 'RUNTIME_OWNER_MISMATCH')
    return runtimeOwner(client)
  }

  async callOriginalCore<M extends AgentMuxRpcMethod>(hostId: string, method: M, params: AgentMuxRpcParams<M>,
    context: AgentMuxRpcCallContext): Promise<AgentMuxRpcResult<M>> {
    const client = this.configuredClient(hostId)
    const originalParams = (method === 'message.read' || method === 'message.dispatch.read') && 'forwardRpc' in client
      ? { ...params, hostId: 'local' } as AgentMuxRpcParams<M> : params
    const result = await callOriginalDesktopHost(client, method, originalParams, context, context.runtimeFence)
    if ((method === 'runtime.owner.identity' || method === 'skill.preview') && this.configuredClient(hostId) !== client) throw new AgentMuxError(
      'The original Runtime carrier changed during the read. Its Agent and work remain available.', 'RUNTIME_OWNER_MISMATCH')
    return (method === 'message.read' || method === 'message.dispatch.read') ? { ...result, hostId } as AgentMuxRpcResult<M> : result
  }

  async readStorageRecovery(): Promise<DesktopStorageRecoveryRead> {
    const client = this.configuredClient('local'), controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(new Error('Reading the original backup status is overdue. Existing work remains available.')), 15_000)
    try {
      const context = { transport: 'unix' as const, signal: controller.signal }
      const { owner } = await callOriginalDesktopHost(client, 'runtime.owner.identity', {}, context)
      const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
      const result = await callOriginalDesktopHost(client, 'storage.recovery.status', {}, context, fence)
      if (this.configuredClient('local') !== client) throw new AgentMuxError('The original backup Host changed. Its last observed recovery point is retained.', 'RUNTIME_OWNER_MISMATCH')
      return projectStorageRecoveryRead(fence, result.status)
    } finally { clearTimeout(deadline) }
  }

  readonly storageRetention: DesktopStorageRetentionApi = {
    inspect: async owner => {
      const read = await this.callOriginalLocalStorage('storage.retention.inspect', {}, owner)
      return { owner: read.owner, policy: read.result.policy }
    },
    preview: async (owner, input) => (await this.callOriginalLocalStorage('storage.retention.preview', input, owner)).result.plan,
    apply: async (owner, input) => (await this.callOriginalLocalStorage('storage.retention.apply', input, owner)).result.receipt
  }

  async callOriginalLocalStorage<M extends 'storage.retention.inspect' | 'storage.retention.preview' | 'storage.retention.apply' |
    'storage.backup.list' | 'storage.restore.preflight' | 'storage.restore.apply' | 'storage.restore.inspect'>(
    method: M, input: AgentMuxRpcParams<M>, owner?: import('@agentmux/core').AgentMuxRuntimeFence, readReconnectedOwner?: true
  ) {
    const client = this.configuredClient('local'), context = { transport: 'unix' as const }
    if ((method === 'storage.retention.inspect' || method === 'storage.backup.list') && owner === undefined) {
      const { owner: current } = await callOriginalDesktopHost(client, 'runtime.owner.identity', {}, context)
      owner = { runtimeId: current.runtimeId, ownerInstanceId: current.ownerInstanceId }
    }
    if (!owner || typeof owner !== 'object' || Object.keys(owner).some(key => key !== 'runtimeId' && key !== 'ownerInstanceId') ||
      typeof owner.runtimeId !== 'string' || !owner.runtimeId.trim() || typeof owner.ownerInstanceId !== 'string' || !owner.ownerInstanceId.trim())
      throw new AgentMuxError('Read the original backup Host before requesting a storage operation.', 'INVALID_CONTROL_REQUEST')
    const expectedRuntimeId = owner.runtimeId
    const result = await callOriginalDesktopHost(client, method, input, context, owner).catch(async error => {
      // An explicit inspection can observe the durable receipt after the same
      // Runtime restarts. The admission fence for any publication stays exact.
      if (method !== 'storage.restore.inspect' || !readReconnectedOwner || error?.code !== 'RUNTIME_OWNER_CHANGED') throw error
      const { owner: current } = await callOriginalDesktopHost(client, 'runtime.owner.identity', { expectedRuntimeId }, context)
      if (current.runtimeId !== expectedRuntimeId || this.configuredClient('local') !== client) throw new AgentMuxError(
        'The original backup Host changed. Keep and check the original operation.', 'RUNTIME_OWNER_MISMATCH')
      owner = { runtimeId: current.runtimeId, ownerInstanceId: current.ownerInstanceId }
      return await callOriginalDesktopHost(client, method, input, context, owner)
    })
    if (this.configuredClient('local') !== client) throw new AgentMuxError(
      'The original backup Host changed during this request. Check the original Host before requesting another change.', 'RUNTIME_OWNER_MISMATCH')
    return { owner, result }
  }

  async createStorageBackup(owner: import('@agentmux/core').AgentMuxRuntimeFence): Promise<DesktopStorageRecoveryRead> {
    if (!owner || typeof owner !== 'object' || Object.keys(owner).some(key => !['runtimeId', 'ownerInstanceId'].includes(key)) ||
      typeof owner.runtimeId !== 'string' || !owner.runtimeId.trim() || typeof owner.ownerInstanceId !== 'string' || !owner.ownerInstanceId.trim())
      throw new AgentMuxError('Select the original observed backup Host before retrying.', 'INVALID_CONTROL_REQUEST')
    owner = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
    const client = this.configuredClient('local'), controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(new Error('Creating the original backup is still unconfirmed. Check this same Host; current work remains available.')), 60_000)
    try {
      const context = { transport: 'unix' as const, signal: controller.signal }
      // The Core fence qualifies this exact operation. No alternate Host, Run or input is selected.
      await callOriginalDesktopHost(client, 'storage.backup.create', {}, context, owner)
      const result = await callOriginalDesktopHost(client, 'storage.recovery.status', {}, context, owner)
      if (this.configuredClient('local') !== client) throw new AgentMuxError('The original backup Host changed. Its operation and recovery points are retained.', 'RUNTIME_OWNER_MISMATCH')
      return projectStorageRecoveryRead(owner, result.status)
    } finally { clearTimeout(deadline) }
  }

  async subscribeOriginalCore<M extends import('@agentmux/core').AgentMuxRpcStreamMethod>(hostId: string, method: M,
    params: import('@agentmux/core').AgentMuxRpcStreamParams<M>, handlers: import('@agentmux/core').AgentMuxRpcSubscriptionOptions<M>, context: AgentMuxRpcCallContext) {
    if (context.principal?.kind === 'device' && !context.forwarding) throw new AgentMuxError(
      'The original device forwarding authority is unavailable. Its work and observations are retained.', 'CONTROL_UNAVAILABLE')
    return await subscribeOriginalDesktopHost(this.configuredClient(hostId), method, params, { ...handlers,
      ...(context.signal ? { signal: context.signal } : {}), ...(context.forwarding ? { forwarding: context.forwarding } : {}),
      ...(context.caller ? { credentials: context.caller } : {}) }, context.runtimeFence)
  }

  callHostRoute<M extends DesktopHostRouteMethod>(target: DesktopHostRouteTarget, method: M,
    params: import('@agentmux/core/host-route').HostRouteParams[M], signal?: AbortSignal
  ): Promise<import('@agentmux/core/host-route').HostRouteResults[M]> {
    return callDesktopHostRoute(hostId => this.configuredClient(hostId), target, method, params, signal)
  }

  meshSpaceMountTransport(hostId: string) {
    const mesh = readMeshSpaceSource(hostId)
    return mesh ? this.meshSpace.transport(mesh) : undefined
  }

  /** Borrow the selected carrier, retaining the source Runtime and original inner namespace. */
  private spaceMountHost(hostId: string, onReplaced?: (error: AgentMuxError) => void) {
    const mesh = this.meshSpaceMountTransport(hostId)
    if (mesh) return mesh
    const host = this.hosts.get(hostId)
    if (!host) throw new AgentMuxError('The original Space Host is not configured. Its mount and input are retained.', 'UNKNOWN_HOST')
    const client = this.configuredClient(hostId)
    const replaced = () => this.hosts.get(hostId)?.client !== client
    const isCurrent = () => !replaced() && !this.hostReconfigurationReservations.has(hostId)
    const changed = () => {
      const error = new AgentMuxError('The configured Space carrier changed. Keep the original mount and reread its exact Runtime.', 'RUNTIME_OWNER_MISMATCH')
      // A reservation can end with the same client. Only an actual swap retires its reader.
      if (onReplaced && replaced()) { const notify = onReplaced; onReplaced = undefined; notify(error) }
      return error
    }
    const assertCurrent = () => { if (!isCurrent()) throw changed() }
    const disposers = host.historyObservationDisposers
    const retainReader = (dispose: () => Promise<void>) => {
      if (replaced()) throw changed()
      const retire = async () => {
        try { if (onReplaced && replaced()) changed() } finally { await dispose() }
      }
      disposers.add(retire)
      return () => disposers.delete(retire)
    }
    const rpc: Pick<AgentMuxRpcClient, 'call' | 'subscribe'> = {
      call: async (method, params, context = {}) => { assertCurrent(); const result = await callOriginalDesktopHost(client, method, params, context.signal ? { signal: context.signal } : {}, context.runtimeFence); assertCurrent(); return result },
      subscribe: async (method, params, handlers) => { assertCurrent(); return await subscribeOriginalDesktopHost(client, method, params, handlers, handlers.runtimeFence) }
    }
    // Files may have an authoritative effect ACK when the carrier changes while
    // awaiting it. Preserve that receipt; its original client decides adoption.
    const retainedRpc: Pick<AgentMuxRpcClient, 'call' | 'subscribe'> = {
      call: async (method, params, context = {}) => {
        assertCurrent()
        return await callOriginalDesktopHost(client, method, params, context, context.runtimeFence)
      },
      subscribe: rpc.subscribe
    }
    const readingFence = () => {
      const owner = runtimeOwner(client)
      return owner?.availability === 'connected' ? { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId } : undefined
    }
    // Cleanup may outlive a configuration swap, but never dial a known
    // disconnected carrier or cross its original Runtime instance.
    const viewReleasePort = (fence: import('@agentmux/core').AgentMuxRuntimeFence | undefined): AgentMuxRpcClient['call'] => {
      const current = readingFence(), transport = client.remoteTransportObservation?.()
      if (transport && transport.state !== 'connected') throw new AgentMuxError(
        'The original carrier is disconnected. Its window release is unconfirmed.', 'CONTROL_UNAVAILABLE')
      if ('runtimeOwnerIdentity' in client && (!fence || current?.runtimeId !== fence.runtimeId || current.ownerInstanceId !== fence.ownerInstanceId)) throw changed()
      return (method, params, context = {}) => callOriginalDesktopHost(client, method, params, context, fence)
    }
    return { rpc, retainedRpc, assertCurrent, isCurrent, retainReader, readingFence, viewReleasePort }
  }
  async spaceMountResources(hostId: string, signal?: AbortSignal): Promise<SpaceMountResources> {
    return this.readOriginal(hostId, undefined, signal, async ({ rpc, assertCurrent }, signal) => {
      const { owner } = await rpc.call('runtime.owner.identity', {}, signal ? { signal } : {})
      // app.snapshot bounds its result without a cursor. A full page cannot prove uniqueness.
      const limit = 100
      const snapshot = await rpc.call('app.snapshot', { include: ['workspaces'], limit }, { ...(signal ? { signal } : {}), runtimeFence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId } })
      const workspaceIssue = snapshot.unavailable.find(item => item.source === 'workspaces' || item.source === 'filesystem')?.message ??
        (snapshot.workspaces.length >= limit ? 'The workspace list may be incomplete.' : undefined)
      assertCurrent()
      return { hostId, runtimeId: owner.runtimeId, workspaces: snapshot.workspaces, ...(workspaceIssue ? { workspaceIssue } : {}) }
    })
  }
  /** Visible Folder artwork is scoped to the selected carrier. Never race alternate
   * devices or turn this weak read into a saved SSH connection attempt. */
  async spaceFolderAppearance(input: SpaceMountMethods['folderAppearance']['input'], signal: AbortSignal): Promise<SpaceMountMethods['folderAppearance']['result']> {
    signal.throwIfAborted()
    const unavailable = () => new AgentMuxError('The original device could not confirm this Folder image. Refresh the selected device.', 'CONTROL_UNAVAILABLE')
    if ('reference' in input && input.resourceHostId !== 'local') throw unavailable()
    const { hostId, repoPath } = input
    const spaceId = 'reference' in input ? input.reference.spaceId : directoryIdentity('local', repoPath)
    const expected = 'reference' in input ? input.reference.runtimeId : input.expectedRuntimeId
    const source = readMeshSpaceSource(hostId)
    const carrier = this.spaceMountHost(hostId)
    const fence = carrier.readingFence()
    if (source) {
      if (source.runtimeId !== expected) throw unavailable()
    } else {
      if (!fence || expected && fence.runtimeId !== expected) throw unavailable()
      if (hostId !== 'local' && this.hosts.get(hostId)?.client.remoteTransportObservation?.()?.state !== 'connected') throw unavailable()
    }
    const { catalog } = await carrier.rpc.call('space.inspect', { target: { spaceId }, presentation: 'appearance' },
      { signal, ...(fence ? { runtimeFence: fence } : {}) })
    signal.throwIfAborted()
    carrier.assertCurrent()
    const current = carrier.readingFence()
    if (fence && (current?.runtimeId !== fence.runtimeId || current.ownerInstanceId !== fence.ownerInstanceId)) throw unavailable()
    const space = catalog.spaces[0], item = catalog.appearance?.[0]
    if (catalog.spaces.length !== 1 || space?.spaceId !== spaceId || space.kind !== 'folder' || space.hostId !== 'local' ||
        space.directoryPath !== repoPath || item?.spaceId !== spaceId || item.issue) throw unavailable()
    if (item.glyph) return { kind: 'directory', icon: null, glyph: item.glyph }
    if (!item.image || item.preset !== 'repository' && item.preset !== 'directory') throw unavailable()
    return { kind: item.preset, icon: item.image.dataUrl }
  }

  async spacePathStyle(hostId: string, expectedRuntimeId?: string, signal?: AbortSignal) {
    return this.readOriginal(hostId, expectedRuntimeId, signal, async (carrier, attempt) => {
      // Hold the same authenticated Mesh connection until both observations settle.
      const mesh = 'acquireReadingFence' in carrier ? carrier : undefined
      const release = mesh?.retainReader()
      try {
        const owner = mesh ? await mesh.acquireReadingFence(attempt) : carrier.readingFence() ??
          (await carrier.rpc.call('runtime.owner.identity', expectedRuntimeId ? { expectedRuntimeId } : {}, attempt ? { signal: attempt } : {})).owner
        if (expectedRuntimeId && owner.runtimeId !== expectedRuntimeId) throw new AgentMuxError(
          'The original path belongs to a different Runtime. Refresh this device to check its home.', 'RUNTIME_OWNER_MISMATCH')
        const fence = mesh ? owner : { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
        const style = await readSpacePathStyle(carrier.rpc, fence, attempt)
        carrier.assertCurrent()
        return style
      } finally { release?.() }
    })
  }
  async meshFolderSpaces(hostId: string, signal?: AbortSignal): Promise<OriginalFolderSpace[]> {
    const source = readMeshSpaceSource(hostId)
    if (!source) throw new AgentMuxError('Choose the original Mesh device from Space.', 'INVALID_CONTROL_REQUEST')
    const { rpc } = this.meshSpace.transport(source)
    const { catalog } = await rpc.call('space.ls', { target: {}, directory: true }, signal ? { signal } : {})
    return originalFolderSpaces(hostId, source.runtimeId, catalog)
  }
  async meshSpaceIndex(hostId: string, signal?: AbortSignal): Promise<SpaceMountMethods['meshSpaceIndex']['result']> {
    const source = readMeshSpaceSource(hostId)
    if (!source) throw new AgentMuxError('Choose the original Mesh device from Space.', 'INVALID_CONTROL_REQUEST')
    const { rpc } = this.meshSpace.transport(source)
    const { spaces, unavailable } = await rpc.call('app.snapshot', { include: ['spaces'] }, signal ? { signal } : {})
    const issue = unavailable.find(item => item.source === 'spaces')
    if (issue) throw new AgentMuxError(issue.message, issue.code)
    return spaces.filter(space => space.kind === 'folder').map(space => ({
      target: { hostId, reference: { runtimeId: source.runtimeId, spaceId: space.spaceId } },
      resource: { hostId: space.hostId, name: space.name, path: space.directoryPath }
    }))
  }
  async readMountedMoteLink(input: LinkedMoteAddress, signal?: AbortSignal) {
    const host = this.hosts.get(input.hostId)?.config
    if (!host || host.kind === 'local' || host.runtimeId !== undefined && host.runtimeId !== input.address.runtimeId)
      throw new AgentMuxError('请选择这个链接的原设备连接。', 'RUNTIME_OWNER_MISMATCH')
    return this.readOriginal(input.hostId, input.address.runtimeId, signal, async ({ rpc, assertCurrent }, signal) => {
      const result = await readLinkedMoteSource(input, host.label, rpc, signal)
      assertCurrent()
      return result
    })
  }
  async readMountedMoteAvatar(input: SpaceMountMethods['linkedMoteAvatar']['input'], signal?: AbortSignal) {
    const { rpc, context } = await this.mountedSpaceControl(input, signal)
    const params = { target: { ...input.avatar, objectKey: input.reference.spaceId } }
    return parseMoteAvatarWriteResult('space.mote.avatar.read', await rpc.call('space.mote.avatar.read', params, context), params).image
  }
  /** Reach a bound Source without replacing its Host or substituting a local
   * Session. Explicit Mesh paths, local and unbound Hosts keep their own port. */
  private async readOriginal<T>(hostId: string, expected: string | undefined, signal: AbortSignal | undefined,
    read: (carrier: ReturnType<RuntimeController['spaceMountHost']>, signal?: AbortSignal) => Promise<T>,
    onReplaced?: (error: AgentMuxError) => void) {
    const original = this.spaceMountHost(hostId, onReplaced)
    return this.selectHostRead(hostId, expected, signal, attempt => read(original, attempt), read, original)
  }

  private async selectHostRead<T>(hostId: string, expected: string | undefined, signal: AbortSignal | undefined,
    primary: (signal?: AbortSignal) => Promise<T>,
    alternate: (carrier: ReturnType<MeshSpaceConnections['transport']>, signal: AbortSignal) => Promise<T>,
    original?: ReturnType<RuntimeController['spaceMountHost']>) {
    const host = this.hosts.get(hostId), config = host?.config
    const runtimeId = config?.kind === 'ssh' && config.runtimeId
    const routes = this.savedDeviceRoutes
    if (!runtimeId || !routes || expected && expected !== runtimeId) return primary(signal)
    return selectRuntimeRead<SavedDeviceRoute | undefined, T>(undefined, () => routes(runtimeId), async (link, attempt) => {
      if (!link) return primary(attempt)
      if (this.hosts.get(hostId) !== host) throw new AgentMuxError('The original Host changed during discovery.', 'RUNTIME_OWNER_MISMATCH')
      const binding = original ?? this.spaceMountHost(hostId)
      return this.meshSpace.readSaved({ ...link, runtimeId }, attempt, binding, alternate)
    }, signal, error => runtimeReadInterrupted(error) ||
      // Existing mounts can also encounter an untyped transport close.
      Boolean(original && error instanceof Error && !('code' in error)))
  }

  /** Select a port before handing off an intent. No effect, attachment, reader
   * token or input receipt ever enters the candidate race. */
  private async originalPort(hostId: string, runtimeId: string, signal?: AbortSignal, onReplaced?: (error: AgentMuxError) => void) {
    const host = this.hosts.get(hostId)
    signal?.throwIfAborted()
    if (!this.savedDeviceRoutes || host?.config?.kind !== 'ssh' || host.config.runtimeId !== runtimeId)
      return this.spaceMountHost(hostId, onReplaced)
    const owner = runtimeOwner(host.client)
    if (owner?.runtimeId === runtimeId && owner.availability === 'connected' && host.client.remoteTransportObservation?.()?.state === 'connected')
      return this.spaceMountHost(hostId, onReplaced)
    return (await this.mountedSpaceControl({ hostId, expectedRuntimeId: runtimeId }, signal, onReplaced)).carrier
  }

  async spaceMountAgentLocations({ hostId, agentSessionIds, expectedRuntimeId, position }: SpaceMountMethods['agentLocations']['input'], signal?: AbortSignal) {
    return this.readOriginal(hostId, expectedRuntimeId, signal, async (carrier, signal) => {
      const context = signal ? { signal } : {}
      const { owner } = await carrier.rpc.call('runtime.owner.identity', expectedRuntimeId ? { expectedRuntimeId } : {}, context)
      if (expectedRuntimeId && owner.runtimeId !== expectedRuntimeId) throw new AgentMuxError('The route no longer identifies the original Source Runtime. Its Agent Sessions are retained.', 'RUNTIME_OWNER_MISMATCH')
      const fenced = { ...context, runtimeFence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId } }
      const result = position ? await carrier.rpc.call('space.inspect', { target: {
        ...(position.spaceId ? { spaceId: position.spaceId } : {}), ...(position.zoneId ? { zoneId: position.zoneId } : {}),
        tabId: position.tabId, regionId: position.regionId, displayWorkspaceId: position.displayWorkspaceId, groupId: position.groupId
      } }, fenced) : await carrier.rpc.call('space.agent-locations', { runtimeId: owner.runtimeId, agentSessionIds }, fenced).catch(cause => {
        if (cause instanceof AgentMuxError && cause.code === 'RPC_METHOD_NOT_FOUND') {
          carrier.assertCurrent()
          throw new AgentMuxError('The original Host Core does not provide Agent location lookup.', SOURCE_AGENT_LOCATIONS_UNSUPPORTED, owner.runtimeId)
        }
        throw cause
      })
      carrier.assertCurrent()
      const observation = sourceAgentLocations(result.catalog, owner.runtimeId, agentSessionIds)
      if (position) observation.locations = observation.locations.filter(entry => entry.position && sourcePositionKey(entry.position) === sourcePositionKey(position))
      return observation
    })
  }
  async openProjectTerminal(intent: import('../shared/project-terminal.js').ProjectTerminalIntent, signal: AbortSignal) {
    return await openProjectTerminal(await this.originalPort(intent.hostId, intent.reference.runtimeId, signal), intent, signal)
  }
  private async reviewedProject({ target, terminal, request }: MountedTerminalProposal, signal: AbortSignal) {
    const { hostId, spaceId, workspaceId, zoneId, workspacePath } = target
    const reference = { runtimeId: request.expectedRuntimeId, spaceId }
    const ports = await this.originalPort(hostId, reference.runtimeId, signal)
    return { ports, intent: { hostId, reference, workspaceId, zoneId, workspacePath,
      tabId: terminal.tabId, regionId: terminal.regionId, operationId: terminal.createOperationId } }
  }
  async openReviewedProjectTerminal(plan: MountedTerminalProposal, signal: AbortSignal) {
    const { ports, intent } = await this.reviewedProject(plan, signal)
    return await openReviewedProjectTerminal(ports, intent, plan.request.program, signal, plan.target.ownerInstanceId, plan.target)
  }
  async inspectReviewedProjectTerminal(plan: MountedTerminalProposal, signal: AbortSignal) {
    const { ports, intent } = await this.reviewedProject(plan, signal)
    return await inspectReviewedProjectTerminal(ports, intent, signal, plan.target.ownerInstanceId)
  }
  async openProjectTerminalSurface(input: import('../shared/project-terminal.js').ProjectTerminalMember, config: AppConfig,
    listener: (event: import('../shared/space-mount.js').SpaceMountMemberEvent) => void, signal: AbortSignal) {
    const carrier = await this.originalPort(input.hostId, input.target.reference.runtimeId, signal, error => listener({ type: 'error', error: { code: error.code, message: error.message } }))
    return await openProjectTerminalSurface(input, { ...carrier,
      project: subject => projectSession(subject, config, undefined, () => ({})) }, listener, signal)
  }
  async openMountedSpaceMember(input: import('../shared/space-mount.js').SpaceMountMemberRoute, config: AppConfig,
    listener: (event: import('../shared/space-mount.js').SpaceMountMemberEvent) => void, signal: AbortSignal) {
    const carrier = await this.originalPort(input.hostId, input.target.reference.runtimeId, signal, 'kind' in input.target && input.target.kind === 'conversation'
      ? error => listener({ type: 'error', error: { code: error.code, message: error.message } }) : undefined)
    const workPlacement: WorkPlacementProjection = (agentHostId, binding) => ({ workPlacement: {
      agentHostId, resourceHostId: binding?.resourceRuntimeId === input.target.reference.runtimeId ? input.hostId : null } })
    return await createSpaceMemberSurface(input, { ...carrier,
      project: (subject, capabilities) => projectSession(subject, config, () => capabilities, workPlacement),
      projectTerminal: subject => projectSession(subject, config, undefined, workPlacement) }, listener, signal)
  }
  async mountedSpaceHostChoices(target: SpaceMountSourceTarget, signal?: AbortSignal): Promise<import('../shared/space-mount.js').SpaceMountHostChoices> {
    const { rpc, context } = await this.mountedSpaceControl(target, signal)
    const result = await rpc.call('settings.hosts.ls', {}, context)
    const parsed = parseHostConfigurations(result.hosts)
    if (!parsed.success) throw new AgentMuxError('The original Host choices are unreadable. No observer-local configuration was substituted.', 'CONTROL_PROTOCOL_ERROR')
    const runtimeId = 'expectedRuntimeId' in target ? target.expectedRuntimeId : target.reference.runtimeId
    return { runtimeId, hosts: parsed.data.map(host => ({ hostId: host.id, label: host.label, kind: host.kind,
      runtimeId: host.kind === 'local' ? runtimeId : host.runtimeId ?? null })) }
  }

  async inspectProjectDirectory(hostId: string, input: import('@agentmux/core/space-folder').FolderDirectoryInspectInput) {
    const { rpc } = await this.sourceFilesControl({ hostId, expectedRuntimeId: input.runtimeId })
    return await rpc.call('space.folder.inspect', input)
  }
  async registerFolderSpace(hostId: string, registration: import('@agentmux/core/space-folder').FolderSpaceRegisterInput, signal?: AbortSignal) {
    const packet = structuredClone(registration)
    const { rpc } = await this.sourceFilesControl({ hostId, expectedRuntimeId: packet.runtimeId }, signal)
    return await rpc.call('space.folder.register', packet)
  }
  /** Source identity, not the observer's Workspace ID, selects every original Files request. */
  private async sourceFilesControl(target: SpaceMountSourceTarget, signal?: AbortSignal) {
    const { hostId } = target
    const { carrier, context: { runtimeFence: fence } } = await this.mountedSpaceControl(target, signal)
    const rpc: Pick<AgentMuxRpcClient, 'call' | 'subscribe'> = {
      call: (method, params, context = {}) => {
        if (context.runtimeFence && (context.runtimeFence.runtimeId !== fence.runtimeId || context.runtimeFence.ownerInstanceId !== fence.ownerInstanceId)) throw new AgentMuxError('Keep the original Source Runtime fence.', 'RUNTIME_OWNER_MISMATCH')
        return carrier.retainedRpc.call(method, params, { ...(signal ? { signal } : {}), ...context, runtimeFence: fence })
      },
      subscribe: (method, params, handlers) => {
        if (handlers.runtimeFence && (handlers.runtimeFence.runtimeId !== fence.runtimeId || handlers.runtimeFence.ownerInstanceId !== fence.ownerInstanceId)) throw new AgentMuxError('Keep the original Source reader Runtime fence.', 'RUNTIME_OWNER_MISMATCH')
        return carrier.retainedRpc.subscribe(method, params, { ...(signal ? { signal } : {}), ...handlers, runtimeFence: fence })
      }
    }
    return { ...carrier, rpc, target: { hostId, expectedRuntimeId: fence.runtimeId } }
  }
  async resolveSourceFiles(target: SpaceMountSourceTarget, selection: SourceFilesSelection, signal?: AbortSignal) {
    const original = structuredClone(selection), source = await this.sourceFilesControl(target, signal)
    const result = await resolveSourceFiles(source.rpc, source.target, original, signal)
    source.assertCurrent()
    return result
  }
  async sourceFilesCall<M extends SourceFilesMethod>(target: SpaceMountSourceTarget, method: M,
    params: AgentMuxRpcParams<M>, signal?: AbortSignal): Promise<SourceFilesResult<M>> {
    if (!(SOURCE_FILES_METHODS as readonly string[]).includes(method)) throw new AgentMuxError('Use an original supported Files operation.', 'INVALID_CONTROL_REQUEST')
    const original = structuredClone(params), source = await this.sourceFilesControl(target, signal)
    const result = await source.rpc.call(method, original)
    return { result, carrierCurrent: source.isCurrent() }
  }
  async watchSourceFiles(target: SpaceMountSourceTarget, params: import('@agentmux/core').AgentMuxRpcStreamParams<'file.mutation.watch'>,
    handlers: AgentMuxRpcSubscriptionOptions<'file.mutation.watch'>): Promise<AgentMuxRpcSubscription> {
    const original = structuredClone(params), source = await this.sourceFilesControl(target, handlers.signal)
    let reader: AgentMuxRpcSubscription | undefined, ended = false, endError: Error | undefined, disposing: Promise<void> | undefined
    const dispose = () => reader ? disposing ??= reader.dispose() : Promise.resolve()
    const end = (error?: Error) => {
      if (ended) return
      ended = true; endError = error
      void dispose().catch(() => {})
      handlers.onEnd?.(error)
    }
    const current = () => {
      if (ended) return false
      try { handlers.signal?.throwIfAborted(); source.assertCurrent(); return true }
      catch (error) { end(error as Error); return false }
    }
    try {
      reader = await source.rpc.subscribe('file.mutation.watch', original, { ...handlers,
        onInitial: value => { if (current()) handlers.onInitial(value) },
        onEvent: value => { if (current()) handlers.onEvent(value) },
        ...(handlers.onFrame ? { onFrame: frame => { if (current()) handlers.onFrame!(frame) } } : {}), onEnd: end })
      if (!current()) {
        await dispose(); handlers.signal?.throwIfAborted()
        throw endError ?? new AgentMuxError('The original Source reader ended before opening completed.', 'CONTROL_UNAVAILABLE')
      }
      return { subscriptionId: reader.subscriptionId, dispose: async () => { ended = true; await dispose() } }
    } catch (error) { end(error as Error); throw error }
  }
  async inspectFolderSpace(hostId: string, registration: import('@agentmux/core/space-folder').FolderSpaceRegistration, signal?: AbortSignal) {
    const { inspectFolderSpaceRegistration } = await import('@agentmux/core/space-folder-client')
    return this.readOriginal(hostId, registration.runtimeId, signal, ({ rpc }, signal) =>
      inspectFolderSpaceRegistration(rpc, registration, signal ? { signal } : {}))
  }
  async readMountedSpace(target: SpaceMountTarget, signal?: AbortSignal) {
    return this.readOriginal(target.hostId, target.reference.runtimeId, signal, async ({ rpc, assertCurrent }, signal) => {
      const snapshot = await readSpaceSnapshot(rpc, target.reference, signal ? { signal } : {})
      assertCurrent()
      return snapshot
    })
  }
  async applyMountedSpace(target: SpaceMountTarget, edit: import('@agentmux/core').SpaceApply, signal?: AbortSignal) {
    if (edit.reference.runtimeId !== target.reference.runtimeId || edit.reference.spaceId !== target.reference.spaceId) throw new AgentMuxError(
      'This edit belongs to another original Space. Both inputs are retained.', 'RUNTIME_OWNER_MISMATCH')
    const carrier = await this.originalPort(target.hostId, target.reference.runtimeId, signal)
    signal?.throwIfAborted()
    return await carrier.retainedRpc.call('space.apply', edit, signal ? { signal } : {})
  }
  private async mountedSpaceControl(target: SpaceMountSourceTarget, signal?: AbortSignal, onReplaced?: (error: AgentMuxError) => void) {
    const expectedRuntimeId = 'expectedRuntimeId' in target ? target.expectedRuntimeId : target.reference.runtimeId
    return this.readOriginal(target.hostId, expectedRuntimeId, signal, async (carrier, attempt) => {
      const { owner } = await carrier.rpc.call('runtime.owner.identity', { expectedRuntimeId }, attempt ? { signal: attempt } : {})
      if (owner.runtimeId !== expectedRuntimeId) throw new AgentMuxError('The mounted Space belongs to another original Runtime.', 'RUNTIME_OWNER_MISMATCH')
      carrier.assertCurrent()
      const runtimeFence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
      return { carrier, rpc: carrier.rpc, context: { ...(signal ? { signal } : {}), runtimeFence } }
    }, onReplaced)
  }
  async connectMessageProjection(hostId: string, expectedRuntimeId: string, signal?: AbortSignal) {
    const { rpc, context } = await this.mountedSpaceControl({ hostId, expectedRuntimeId }, signal)
    return { rpc, fence: context.runtimeFence }
  }

  private async retainConfiguredReader(host: RuntimeHost, carrier: ReturnType<MeshSpaceConnections['transport']>, attempt: AbortSignal) {
    const release = carrier.retainReader()
    const closed = new AbortController()
    const dispose = () => {
      if (closed.signal.aborted) return
      closed.abort()
      attempt.removeEventListener('abort', dispose)
      host.historyObservationDisposers.delete(dispose)
      release()
    }
    try {
      const fence = await carrier.acquireReadingFence(attempt)
      attempt.throwIfAborted()
      carrier.assertCurrent()
      attempt.addEventListener('abort', dispose, { once: true })
      host.historyObservationDisposers.add(dispose)
      const assertCurrent = () => {
        carrier.assertCurrent()
        if (carrier.readingFence() !== fence) throw new AgentMuxError('The original conversation reader changed.', 'RUNTIME_OWNER_MISMATCH')
      }
      return { rpc: carrier.rpc, fence, assertCurrent, closed: closed.signal, dispose,
        releaseView: (input: AgentMuxRpcParams<'agent.conversation.release'>) =>
          carrier.viewReleasePort(fence)('agent.conversation.release', input) }
    } catch (cause) { dispose(); throw cause }
  }

  /** Choose a carrier before opening a view, reading a native page or acquiring
   * a watch. The selected device principal and fence last until disposal. */
  async connectConfiguredConversation(hostId: string, signal: AbortSignal) {
    const host = this.hosts.get(hostId)
    if (!this.savedDeviceRoutes || host?.config?.kind !== 'ssh' || !host.config.runtimeId) return
    const expectedRuntimeId = host.config.runtimeId
    // Cached transport state cannot prove that a new opening will reach its
    // owner. Probe once before allocating a window, never replay its opening.
    const cached = hostTransportSnapshot(host.client)
    return this.selectHostRead(hostId, expectedRuntimeId, signal, async attempt => {
      const result = await callOriginalDesktopHost(host.client, 'runtime.owner.identity', { expectedRuntimeId }, attempt ? { signal: attempt } : {})
        .catch(cause => {
          if (cause instanceof AgentMuxError && cause.code === 'RPC_METHOD_NOT_FOUND') return
          throw cause
        })
      if (result && result.owner.runtimeId !== expectedRuntimeId || this.hosts.get(hostId) !== host)
        throw new AgentMuxError('The original conversation Host changed.', 'RUNTIME_OWNER_MISMATCH')
      return undefined
    }, (carrier, attempt) => this.retainConfiguredReader(host, carrier, attempt)).catch(cause => {
      // No device confirmed a replacement. An auxiliary observation cannot
      // take away a working configured service with its own owner fence.
      if (!signal.aborted && this.hosts.get(hostId) === host && cached?.state === 'connected' &&
          cached.runtimeId === expectedRuntimeId && runtimeReadInterrupted(cause)) return undefined
      throw cause
    })
  }

  /** Durable original conversation reads need a Core, independent of Region placement or Run. */
  async connectOriginalConversation(source: import('../shared/conversation-read.js').ConversationReadSource, signal?: AbortSignal): Promise<Pick<AgentMuxRpcClient, 'call' | 'subscribe'>> {
    const { rpc, context } = await this.mountedSpaceControl(source, signal)
    return {
      call: (method, params, options) => rpc.call(method, params, { ...options, ...context }),
      subscribe: (method, params, handlers) => rpc.subscribe(method, params, { ...handlers, ...context })
    }
  }
  async describeMountedSpace(target: SpaceMountSourceTarget, signal?: AbortSignal, birth?: Pick<import('@agentmux/core/agent-open-contract').AgentOpenParams['agent.open.describe'], 'execution' | 'executionOnly'>) {
    const { rpc, context } = await this.mountedSpaceControl(target, signal)
    return await rpc.call('agent.open.describe', { expectedRuntimeId: 'expectedRuntimeId' in target ? target.expectedRuntimeId : target.reference.runtimeId, ...birth }, context)
  }
  async mountedSpaceExecutors(target: SpaceMountSourceTarget, agentHostId: string, signal?: AbortSignal, executorId?: string, view?: 'outpost', checkAvailability = false) {
    const { rpc, context } = await this.mountedSpaceControl(target, signal)
    return await rpc.call('settings.executors.discover', { hostId: agentHostId, ...(executorId === undefined ? {} : { executorId }), ...(view ? { view } : {}), refresh: checkAvailability && !view }, context)
  }
  async mountedLaunchSkills(target: SpaceMountSourceTarget, selection: AgentMuxRpcParams<'skill.preview'>, signal?: AbortSignal): Promise<AgentMuxRpcResult<'skill.preview'>> {
    const { rpc, context } = await this.mountedSpaceControl(target, signal)
    return await rpc.call('skill.preview', selection, context)
  }
  async mountedSpaceRouteChoices(target: SpaceMountSourceTarget, signal?: AbortSignal) {
    const { rpc, context } = await this.mountedSpaceControl(target, signal)
    return await rpc.call('route.choices', {}, context)
  }
  async mountedSpaceRouteExecutors(target: SpaceMountSourceTarget, agentTarget: import('@agentmux/core/host-route').HostRouteAgentTarget, signal?: AbortSignal, executorId?: string, view?: 'outpost', checkAvailability = false) {
    const { rpc, context } = await this.mountedSpaceControl(target, signal)
    return await rpc.call('route.executors', { agentTarget, ...(executorId === undefined ? {} : { executorId }), ...(view ? { view } : {}), refresh: checkAvailability && !view }, context)
  }
  async openMountedSpace(target: SpaceMountTarget, request: import('@agentmux/core').AgentMuxRpcParams<'agent.open'>, signal?: AbortSignal) {
    if (request.destination.spaceId !== target.reference.spaceId) throw new AgentMuxError('This creation belongs to another original Space. Keep both requests.', 'SPACE_PARENT_MISMATCH')
    const { rpc, context } = await this.mountedSpaceControl(target, signal)
    return await rpc.call('agent.open', request, context)
  }
  async inspectMountedSpaceRequest(target: SpaceMountTarget, requestId: string, signal?: AbortSignal) {
    const { rpc, context } = await this.mountedSpaceControl(target, signal)
    return await rpc.call('space.inspect', { target: { operationId: requestId } }, context)
  }
  async continueMountedSpaceExecution(target: SpaceMountTarget, execution: import('@agentmux/core').AgentExecutionReference, signal?: AbortSignal) {
    const { rpc, context } = await this.mountedSpaceControl(target, signal)
    const result = await rpc.call('agent.execution.continue', execution, context)
    if (result.session.agentSessionId !== execution.agentSessionId || result.session.creation?.createOperationId !== execution.createOperationId)
      throw new AgentMuxError('The response did not confirm this original Session and creation. Keep its original request.', 'AGENT_CREATION_UNCONFIRMED')
    return { agentSessionId: result.session.agentSessionId, createOperationId: result.session.creation.createOperationId }
  }
  private async mountedNameClient(target: SpaceMountSourceTarget, signal?: AbortSignal) {
    const { rpc, context } = await this.mountedSpaceControl(target, signal)
    return createNameControlClient({ call: (method, input) => rpc.call(method, input, context) })
  }
  private assertMemberNameSource(target: SpaceMountTarget, input: NameControlParams['space.member.name.inspect']) {
    if (input.target.reference.runtimeId !== target.reference.runtimeId || input.target.reference.spaceId !== target.reference.spaceId)
      throw new AgentMuxError('This name belongs to another original Source. Its input is retained.', 'SPACE_PARENT_MISMATCH')
  }
  async inspectMountedMemberName(target: SpaceMountTarget, input: NameControlParams['space.member.name.inspect'], signal?: AbortSignal) {
    this.assertMemberNameSource(target, input)
    return await (await this.mountedNameClient(target, signal)).inspectMember(input)
  }
  async changeMountedMemberName(target: SpaceMountTarget, input: NameControlParams['space.member.name.change'], signal?: AbortSignal) {
    this.assertMemberNameSource(target, input)
    return await (await this.mountedNameClient(target, signal)).changeMember(input)
  }
  async inspectOriginalAgentName(target: { hostId: string; expectedRuntimeId: string }, input: NameControlParams['agent.name.inspect'], signal?: AbortSignal) {
    if (target.expectedRuntimeId !== input.runtimeId) throw new AgentMuxError('This name belongs to another original Agent Runtime. Its input is retained.', 'RUNTIME_OWNER_MISMATCH')
    return await (await this.mountedNameClient(target, signal)).inspectAgent(input)
  }
  async changeOriginalAgentName(target: { hostId: string; expectedRuntimeId: string }, input: NameControlParams['agent.name.change'], signal?: AbortSignal) {
    if (target.expectedRuntimeId !== input.runtimeId) throw new AgentMuxError('This name belongs to another original Agent Runtime. Its input is retained.', 'RUNTIME_OWNER_MISMATCH')
    return await (await this.mountedNameClient(target, signal)).changeAgent(input)
  }
  /** Stage early events privately until one complete, validated opening owns
   * delivery. A losing or cancelled reader can only release its own resources. */
  private async watchOriginal<E, R extends { dispose(): Promise<void> }>(target: SpaceMountTarget,
    listener: (event: E) => void, signal: AbortSignal | undefined,
    open: (rpc: Pick<AgentMuxRpcClient, 'subscribe'>, publish: (event: E) => void,
      fail: (error: unknown) => void, signal?: AbortSignal) => Promise<R>, failure: (error: unknown) => NoInfer<E>) {
    const selected = await this.readOriginal(target.hostId, target.reference.runtimeId, signal, async (port, attempt) => {
      const early: E[] = []
      let active = false, failed: Error | undefined
      const deliver = (event: E) => {
        if (attempt?.aborted) return
        if (active) listener(event)
        else early.push(event)
      }
      const fail = (error: unknown) => {
        if (active) deliver(failure(error))
        else failed = error instanceof Error ? error : new Error(String(error))
      }
      const reader = await open(port.rpc, event => {
        try { port.assertCurrent(); deliver(event) } catch (error) { fail(error) }
      }, fail, attempt)
      try {
        attempt?.throwIfAborted()
        port.assertCurrent()
        if (failed) throw failed
      } catch (error) { await reader.dispose(); throw error }
      const release = () => { void reader.dispose().catch(() => {}) }
      attempt?.addEventListener('abort', release, { once: true })
      return () => {
        attempt?.removeEventListener('abort', release)
        attempt?.throwIfAborted()
        active = true
        if (failed) fail(failed)
        for (const event of early.splice(0)) deliver(event)
        return reader
      }
    })
    return selected()
  }

  async watchMountedSpace(input: SpaceMountWatch, listener: (event: SpaceMountEvent) => void, signal?: AbortSignal) {
    return this.watchOriginal(input, listener, signal, (rpc, publish, fail, signal) =>
      observeSpace(rpc, { reference: input.reference, ...(input.after ? { after: input.after } : {}) }, {
        ...(signal ? { signal } : {}), onChange: snapshot => publish({ type: 'snapshot', snapshot }), onError: fail
      }), spaceObservationError)
  }
  async watchMountedSpaceSessions(input: SpaceMountTarget, listener: (event: import('../shared/space-mount.js').SpaceMountSessionsEvent) => void, signal?: AbortSignal) {
    const { observeSpaceSessionStates } = await import('@agentmux/core/space-session-stream')
    return this.watchOriginal(input, listener, signal, (rpc, publish, fail, signal) =>
      observeSpaceSessionStates(rpc, { reference: input.reference }, {
        ...(signal ? { signal } : {}), onObservation: observation => publish({ type: 'observation', observation }), onError: fail
      }), spaceObservationError)
  }

  /** One trusted App intent, bound to its original configured transport and Core owner.
   * Sampling reuses an already connected owner observation; no extra probe gates healthy samples. */
  callNodeOwner<M extends NodeOwnerMethod>(
    target: NodeOwnerTarget, method: M,
    params: import('@agentmux/core/node-publishing').NodePublishingParams[M], context?: { signal?: AbortSignal }
  ): Promise<import('@agentmux/core/node-publishing').NodePublishingResults[M]>
  async callNodeOwner(
    target: NodeOwnerTarget, method: NodeOwnerMethod,
    params: import('@agentmux/core/node-publishing').NodePublishingParams[NodeOwnerMethod], context: { signal?: AbortSignal } = {}
  ): Promise<import('@agentmux/core/node-publishing').NodePublishingResults[NodeOwnerMethod]> {
    if ((method === 'settings.node.inspect' || method === 'settings.node.configure') && 'target' in params) throw new AgentMuxError(
      'This Node owner call is already bound to its original target. Use the public policy target only at its original ingress.', 'INVALID_CONTROL_REQUEST')
    const client = this.configuredClient(target.hostId)
    const assertCurrent = () => {
      context.signal?.throwIfAborted()
      if (this.configuredClient(target.hostId) !== client) throw new AgentMuxError('The original Node route changed. Keep its request and inspect the original Node.', 'RUNTIME_OWNER_MISMATCH')
    }
    const cached = runtimeOwner(client)
    const owner = method === 'settings.node.resources' && cached?.availability === 'connected' && cached.runtimeId === target.expectedRuntimeId
      ? cached : (await callOriginalDesktopHost(client, 'runtime.owner.identity', { expectedRuntimeId: target.expectedRuntimeId }, context)).owner
    assertCurrent()
    if (owner.runtimeId !== target.expectedRuntimeId) throw new AgentMuxError('The selected Node Runtime changed. Original input and requests are retained.', 'RUNTIME_OWNER_MISMATCH')
    const result = await callOriginalDesktopHost<NodeOwnerMethod>(client, method, params, context, { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId })
    assertCurrent()
    if (result.node.runtimeId !== target.expectedRuntimeId) throw new AgentMuxError('The Node reply belongs to another Runtime. Inspect the original request before saving again.', 'RUNTIME_OWNER_MISMATCH')
    return result
  }

  /** Trusted Desktop acquisition freezes this configured transport and its original Runtime instance.
   * The remote Unix/paired transport supplies its own authenticated principal; no page or local uid
   * is promoted into a remote human confirmation. This port intentionally excludes capsule.input. */
  async capsuleHost(target: { hostId: string; runtimeId: string }, signal?: AbortSignal): Promise<import('@agentmux/core/capsule').CapsulePort> {
    const client = this.configuredClient(target.hostId)
    const assertCurrent = () => {
      if (this.configuredClient(target.hostId) !== client) throw new AgentMuxError('The original Capsule Host route changed. Its saved Browser and data are retained.', 'RUNTIME_OWNER_MISMATCH')
    }
    const { owner } = await callOriginalDesktopHost(client, 'runtime.owner.identity', { expectedRuntimeId: target.runtimeId },
      { transport: 'unix', ...(signal ? { signal } : {}) })
    signal?.throwIfAborted(); assertCurrent()
    const expectedOwner = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
    return { call: async (method, params, context) => {
      assertCurrent(); context?.signal?.throwIfAborted()
      const result = await callOriginalDesktopHost<import('@agentmux/core/capsule').CapsuleMethod>(client, method, params, { transport: 'unix', ...(context?.signal ? { signal: context.signal } : {}) }, expectedOwner)
      assertCurrent(); context?.signal?.throwIfAborted()
      return result as never
    } }
  }

  async watchGoalChanges(handlers: AgentMuxRpcSubscriptionOptions<'goal.watch'>): Promise<AgentMuxRpcSubscription> {
    return await subscribeOriginalDesktopHost(this.configuredClient('local'), 'goal.watch', {}, handlers)
  }

  /** Capture only the selected configured endpoint, never a Binding's execution Host. */
  private async connectionHost(target: { hostId: string; runtimeId?: string }, context: AgentMuxRpcCallContext) {
    if (context.principal?.kind === 'device') throw new AgentMuxError('The original Host transport cannot preserve this device operator identity.', 'CONTROL_UNAVAILABLE')
    const { hostId, runtimeId } = target, client = this.configuredClient(hostId)
    const assertCurrent = () => {
      context.signal?.throwIfAborted()
      if (this.configuredClient(hostId) !== client) throw new AgentMuxError('The configured connector Host changed. Inspect the original operation on its original Host.', 'RUNTIME_OWNER_MISMATCH')
    }
    // Like the Hosted client bootstrap, these are the configured transport's
    // identity reads. They grant no business authority; the actual method below
    // retains its original caller credentials and destination fence.
    const observation = { ...(context.signal === undefined ? {} : { signal: context.signal }) }
    const { owner } = await callOriginalDesktopHost(client, 'runtime.owner.identity', runtimeId === undefined ? {} : { expectedRuntimeId: runtimeId }, observation)
    const expectedOwner = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
    const { ownership } = await callOriginalDesktopHost(client, 'connection.owner.inspect', {}, observation, expectedOwner)
    if (ownership !== 'local') throw new AgentMuxError('This endpoint does not own connections. Its original connection route and Agents are retained.', 'CONTROL_UNAVAILABLE')
    assertCurrent()
    return { client, expectedOwner, assertCurrent, target: { hostId, runtimeId: owner.runtimeId } }
  }

  /** A new trusted client intent can freeze the original local target before writing. */
  async connectionHostingTarget(source: string | { runtimeId: string } = 'local', context: AgentMuxRpcCallContext = { transport: 'unix' }): Promise<ConnectionHostingTarget> {
    if (typeof source === 'string') return (await this.connectionHost({ hostId: source }, context)).target
    if (!source || Object.keys(source).some(key => key !== 'runtimeId') || typeof source.runtimeId !== 'string' || !source.runtimeId.trim() || /[\0\r\n]/u.test(source.runtimeId))
      throw new AgentMuxError('Select the original connector Runtime identity.', 'RUNTIME_OWNER_MISMATCH')
    const matches = [...this.hosts].filter(([, host]) => {
      const owner = runtimeOwner(host.client)
      return owner?.availability === 'connected' && owner.runtimeId === source.runtimeId
    })
    if (!matches.length) throw new AgentMuxError('The original connector Runtime is unavailable. Its saved identities remain readable.', 'RUNTIME_OWNER_MISMATCH')
    // Cached instance observations may straddle a Host restart. The existing
    // owner protocol obtains and fences the current instance on this exact Runtime.
    return (await this.connectionHost({ hostId: matches[0]![0], runtimeId: source.runtimeId }, context)).target
  }

  /** Explicit hosting route; the Binding's execution Host never selects this owner. */
  async callConnectionHost<M extends ConnectionHostMethod>(target: ConnectionHostingTarget, method: M, params: AgentMuxRpcParams<M>,
    context: AgentMuxRpcCallContext = { transport: 'unix' }): Promise<AgentMuxRpcResult<M>> {
    const original = await this.connectionHost(target, context)
    const result = await callOriginalDesktopHost(original.client, method, params, context, original.expectedOwner)
    original.assertCurrent()
    return result
  }

  async watchConnectionMetadata(target: ConnectionHostingTarget, handlers: AgentMuxRpcSubscriptionOptions<'connection.metadata.watch'>,
    context: AgentMuxRpcCallContext = { transport: 'unix' }): Promise<AgentMuxRpcSubscription> {
    // The existing stream wire has no managed caller credentials. Never turn an
    // authenticated Agent/device into this trusted client observation.
    if (context.caller) throw new AgentMuxError('The original metadata stream cannot preserve this caller identity.', 'CONTROL_UNAVAILABLE')
    const signal = context.signal && handlers.signal ? AbortSignal.any([context.signal, handlers.signal]) : context.signal ?? handlers.signal
    const original = await this.connectionHost(target, { ...context, ...(signal === undefined ? {} : { signal }) })
    let subscription: AgentMuxRpcSubscription | undefined, ended = false
    const current = () => {
      if (ended) return false
      try { original.assertCurrent(); return true }
      catch (error) {
        ended = true
        void subscription?.dispose().catch(() => {})
        handlers.onEnd?.(error instanceof Error ? error : new Error(String(error)))
        return false
      }
    }
    subscription = await subscribeOriginalDesktopHost(original.client, 'connection.metadata.watch', {}, { ...handlers, ...(signal === undefined ? {} : { signal }),
      onInitial: value => { if (current()) handlers.onInitial(value) },
      onEvent: value => { if (current()) handlers.onEvent(value) },
      onFrame: value => { if (current()) handlers.onFrame?.(value) },
      onEnd: error => { if (current()) { ended = true; handlers.onEnd?.(error) } }
    }, original.expectedOwner)
    try { original.assertCurrent() }
    catch (error) { ended = true; await subscription.dispose(); throw error }
    return { subscriptionId: subscription.subscriptionId, dispose: async () => { ended = true; await subscription!.dispose() } }
  }

  async readOriginalDispatch(hostId: string, sourceMessageId: string) {
    return { ...await this.configuredClient(hostId).readDispatch({ sourceMessageId }), hostId }
  }

  async sessionDispatches(reference: SessionHistoryReference, options?: import('../shared/contracts.js').SessionDispatchPageOptions) {
    return { ...await this.configuredClient(reference.hostId).listDispatches({ ...options, participantSessionId: reference.agentSessionId }), hostId: reference.hostId }
  }

  async sessionDispatch(reference: SessionHistoryReference, sourceMessageId: string) {
    const original = await this.readOriginalDispatch(reference.hostId, sourceMessageId)
    if (original.dispatch.ownerAgentSessionId !== reference.agentSessionId && original.dispatch.workerAgentSessionId !== reference.agentSessionId) {
      throw new AgentMuxError('This original Dispatch belongs to another participant. The current Session and records remain available.', 'DISPATCH_PARTICIPANT_MISMATCH')
    }
    return original
  }

  /** Original A2A reads require a retained participant, never a live Run or Input. */
  async sessionMessages(reference: SessionHistoryReference, options: import('../shared/contracts.js').SessionMessagePageOptions) {
    return { ...await this.configuredClient(reference.hostId).listMessages({ ...options, participantSessionId: reference.agentSessionId }), hostId: reference.hostId }
  }

  async sessionMessageEvents(reference: SessionHistoryReference, options?: import('../shared/contracts.js').SessionMessageEventsOptions): Promise<AgentMuxRpcResult<'message.events'>> {
    return { ...await this.configuredClient(reference.hostId).listMessageEvents({ ...options, participantSessionId: reference.agentSessionId }), hostId: reference.hostId }
  }

  async sessionSpawns(reference: SessionHistoryReference, options: import('../shared/contracts.js').SessionSpawnPageOptions): Promise<AgentMuxRpcResult<'agent.spawn.ls'>> {
    return { ...await this.configuredClient(reference.hostId).listAgentSpawns({ ...options, participantSessionId: reference.agentSessionId }), hostId: reference.hostId }
  }

  async sessionMessage(reference: SessionHistoryReference, messageId: string, notificationId?: string) {
    const message = await this.configuredClient(reference.hostId).readMessage({ messageId, ...(notificationId === undefined ? {} : { notificationId }) })
    if (message && message.envelope.senderSessionId !== reference.agentSessionId && message.envelope.recipientSessionId !== reference.agentSessionId) throw new AgentMuxError(
      'This original message belongs to another participant. The current Session and reading window are retained.', 'MESSAGE_PARTICIPANT_MISMATCH')
    return { message, hostId: reference.hostId }
  }

  async recordOutboxInbox(hostId: string, source: { runtimeId: string; fingerprint: string }, receipt: NonNullable<AgentMuxRpcResult<'message.federation.approve'>['recipientInbox']>) {
    const client = this.configuredClient(hostId)
    const authority = await client.agentMessageAuthority()
    if (authority.runtimeId !== source.runtimeId || authority.fingerprint !== source.fingerprint)
      throw new AgentMuxError('The original sender changed after Inbox approval. Check the original recipient for the saved message.', 'MESSAGE_PARTICIPANT_MISMATCH')
    return client.recordFederatedInboxReceipt(receipt)
  }

  async notifySessionMessage(reference: SessionHistoryReference, messageId: string, operationId: string) {
    await this.sessionMessage(reference, messageId)
    return { ...await this.configuredClient(reference.hostId).notifyMessages({ operationId, messageIds: [messageId] }), hostId: reference.hostId }
  }

  async inspectSessionMessageNotification(reference: SessionHistoryReference, messageId: string, operationId: string) {
    const { message } = await this.sessionMessage(reference, messageId)
    if (!message) throw new AgentMuxError('The original Inbox message is unavailable.', 'MESSAGE_NOT_FOUND')
    const result = await this.configuredClient(reference.hostId).inspectMessageNotification({ operationId })
    const notice = result.notification
    if (notice && (notice.notificationId !== operationId || notice.key.kind !== 'prompt' || notice.key.submissionId !== operationId ||
        !notice.messageIds.includes(messageId) || notice.key.agentSessionId !== message.envelope.recipientSessionId)) throw new AgentMuxError(
      'This notification input names another original recipient. The message, Agent and original operation are retained.', 'MESSAGE_RECIPIENT_MISMATCH')
    return { ...result, hostId: reference.hostId }
  }

  observeCoreEvents(types: readonly AgentMuxClientEvent['type'][],
    listener: (hostId: string, event: AgentMuxClientEvent) => void): () => void {
    for (const type of types) {
      let listeners = this.coreEventObservers.get(type)
      if (!listeners) { listeners = new Set(); this.coreEventObservers.set(type, listeners) }
      listeners.add(listener)
    }
    return () => { for (const type of types) {
      const listeners = this.coreEventObservers.get(type); listeners?.delete(listener)
      if (!listeners?.size) this.coreEventObservers.delete(type)
    } }
  }

  async inspectGoalAttention(input: { hostId: string; supervisorAgentSessionId: string; supervisorRunId: string; operationId: string }) {
    return await this.configuredClient(input.hostId).inspectAgentPromptSubmission({ kind: 'prompt',
      agentSessionId: input.supervisorAgentSessionId, expectedRun: { runId: input.supervisorRunId }, submissionId: input.operationId })
  }

  rpcClients(hostId?: string): readonly { hostId: string; client: AgentMuxClient }[] {
    if (hostId !== undefined) {
      const host = this.hosts.get(hostId)
      return host ? [{ hostId, client: host.client }] : []
    }
    return [...this.hosts].map(([hostId, host]) => ({ hostId, client: host.client }))
  }

  /** Build once per observation collection; this reads cached identity and performs no I/O. */
  private workPlacementProjection(): WorkPlacementProjection {
    const routes = new Map<string, string | null>()
    for (const [hostId, host] of this.hosts) {
      const observed = runtimeOwner(host.client)?.runtimeId
      const configured = host.config.kind === 'ssh' ? host.config.runtimeId : undefined
      // Both are stable authenticated identities, including a retained identity while offline.
      // A conflict or multiple current routes must not turn a coordinator's alias into local files.
      const conflict = observed !== undefined && configured !== undefined && observed !== configured
      for (const runtimeId of new Set([observed, configured])) {
        if (runtimeId === undefined) continue
        const previous = routes.get(runtimeId)
        routes.set(runtimeId, conflict || routes.has(runtimeId) && previous !== hostId ? null : hostId)
      }
    }
    return (agentHostId, binding) => binding ? { workPlacement: {
      agentHostId, resourceHostId: routes.get(binding.resourceRuntimeId) ?? null
    } } : {}
  }

  runtimeBindings(hostId?: string): Map<string, string> {
    const host = hostId === undefined ? undefined : this.hosts.get(hostId)
    const hosts = hostId === undefined ? [...this.hosts] : host ? [[hostId, host] as const] : []
    return new Map(hosts.flatMap(([hostId, host]) => {
      const identity = runtimeOwner(host.client)
      return host.config.kind === 'ssh' && identity?.availability === 'connected'
        ? [[hostId, identity.runtimeId] as const] : []
    }))
  }

  endpointWarningSnapshot(hostId?: string): RuntimeEndpointWarning[] {
    return [...this.endpointWarnings.values(), ...this.observationWarnings.values()].filter(warning => hostId === undefined || warning.hostId === hostId)
  }

  private clearHostObservationWarnings(hostId: string): void {
    for (const [key, warning] of this.observationWarnings) if (warning.hostId === hostId) this.observationWarnings.delete(key)
  }

  private assertObservationHostConnection(hostId: string, host: RuntimeHost): void {
    if (host.config.kind !== 'ssh' || runtimeOwner(host.client)?.availability === 'connected') return
    // The original connection continues in its existing owner. This read cannot wait on an
    // unconfirmed remote handshake or use its untrusted metadata as another Host's facts.
    if (runtimeOwner(host.client) === null) this.connectEndpointInBackground(hostId, host.client)
    throw new AgentMuxError('The endpoint has not completed its trusted Runtime connection. Other endpoints remain available.', 'RUNTIME_UNAVAILABLE')
  }

  reportBindingSaveFailure(preparation: Pick<RuntimePreparation, 'runtimeBindings'>, error: unknown): void {
    for (const hostId of preparation.runtimeBindings?.keys() ?? []) {
      this.observationWarnings.set(JSON.stringify([hostId, RUNTIME_BINDING_SAVE_STEP]), {
        ...observationWarning(hostId, RUNTIME_BINDING_SAVE_STEP, error, true),
        recovery: 'Refresh the original Host to retry saving its Runtime binding. Its connected Sessions remain available.'
      })
    }
  }

  /** Core is the authority for managed caller capabilities; the renderer never authenticates them. */
  async authorizeAgentCaller(input: { agentSessionId: string; capability: string }): Promise<void> {
    await this.authorizedCallerHost(input)
  }

  private async authorizedCallerHost(input: { agentSessionId: string; capability: string }): Promise<RuntimeHost> {
    const hosts = [...this.hosts.values()]
    // A known exact route avoids unrelated handshakes. Its projection is only a hint:
    // confirm the nonsecret durable identity before sending the capability to its owner.
    const known = hosts.filter(host => {
      if ('sessionObservation' in host.client && !host.client.sessionObservation().hasSnapshot) return false
      if (host.config.kind === 'ssh' && runtimeOwner(host.client)?.availability !== 'connected') return false
      try { return host.client.agentSession(input.agentSessionId).agentSessionId === input.agentSessionId }
      catch (error) {
        if (error instanceof AgentMuxError && error.code === 'UNKNOWN_AGENT_SESSION') return false
        throw error
      }
    })
    const scopes = known.length === 1 ? known : hosts
    const observed = await Promise.allSettled(scopes.map(async host => {
      // A previously confirmed Hosted fence still admits an exact authority read
      // when an independent identity refresh is unconfirmed. First adoption stays gated.
      if (runtimeOwner(host.client) === null) this.assertObservationHostConnection(host.config.id, host)
      const ownerRuntimeId = runtimeOwner(host.client)?.runtimeId
      const session = await host.client.readAgentSession(input.agentSessionId)
      return { host, ownerRuntimeId, owns: session?.hostId === 'local' && session.agentSessionId === input.agentSessionId }
    }))
    const owners = observed.flatMap(result => result.status === 'fulfilled' && result.value.owns ? [result.value] : [])
    if (owners.length > 1) {
      throw new AgentMuxError('The caller Session has multiple authoritative Host routes. Select its original owner; no capability was sent.', 'AMBIGUOUS_AGENT_SESSION')
    }
    const unconfirmed = observed.find(result => result.status === 'rejected')
    if (unconfirmed?.status === 'rejected') {
      throw unconfirmed.reason instanceof AgentMuxError ? unconfirmed.reason
        : new AgentMuxError('The caller Session owner could not be confirmed. Refresh the original Host without replaying this operation.', 'AGENT_SESSION_STORE_READ_UNCONFIRMED')
    }
    const owner = owners[0]
    if (!owner) throw new AgentMuxError('The caller Session has no confirmed owner.', 'UNKNOWN_AGENT_SESSION')
    const assertOwner = () => {
      if (this.hosts.get(owner.host.config.id) !== owner.host || runtimeOwner(owner.host.client)?.runtimeId !== owner.ownerRuntimeId) {
        throw new AgentMuxError('The caller Host changed while resolving its owner. Read the original owner again.', 'RUNTIME_OWNER_MISMATCH')
      }
      if (runtimeOwner(owner.host.client) === null) this.assertObservationHostConnection(owner.host.config.id, owner.host)
    }
    assertOwner()
    await owner.host.client.authorizeAgentCaller(input.capability, input.agentSessionId)
    assertOwner()
    return owner.host
  }


  private async trackHostOperation<T>(hostId: string, operation: () => Promise<T>): Promise<T> {
    if (this.hostReconfigurationReservations.has(hostId)) {
      throw new Error(`Runtime host is being reconfigured: ${hostId}`)
    }
    const host = this.hosts.get(hostId)
    if (host) {
      host.activeOperations++
      host.operationRevision++
    }
    try {
      return await operation()
    } finally {
      if (host) host.activeOperations--
    }
  }

  private assertHostsIdle(hostIds: readonly string[]): void {
    for (const hostId of hostIds) {
      if (this.hostReconfigurationReservations.has(hostId) || this.hosts.get(hostId)?.activeOperations ||
          [...this.sessionAttachmentTails.keys()].some(key => sessionAttachmentHostId(key) === hostId)) {
        throw new AgentMuxError(`Runtime host ${hostId} has work in progress. Retry this edit after it settles.`, 'SETTING_RESOURCE_IN_USE')
      }
    }
  }

  private async sessionByTarget(
    client: AgentMuxClient,
    target: AgentMuxRuntimeSubjectTarget,
    config: AppConfig,
    knownRun?: AgentMuxRun
  ): Promise<SessionSnapshot> {
    const subject = await client.runtimeSubject(target, knownRun)
    const hostId = [...this.hosts].find(([, host]) => host.client === client)?.[0]
    if (!hostId) throw new AgentMuxError('Session owner is no longer configured.', 'RUNTIME_UNAVAILABLE')
    return projectSession({ ...subject, hostId }, config, providerCapabilitiesFrom(client), this.workPlacementProjection())
  }

  private async serializeSessionAttachment<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.sessionAttachmentTails.get(key) ?? Promise.resolve()
    const result = previous.catch(() => {}).then(operation)
    const tail = result.then(() => {}, () => {})
    this.sessionAttachmentTails.set(key, tail)
    try {
      return await result
    } finally {
      if (this.sessionAttachmentTails.get(key) === tail) this.sessionAttachmentTails.delete(key)
    }
  }

  private async releaseSessionAttachments(webContentsId: number): Promise<void> {
    const attachmentIds = [...this.sessionAttachmentLeases.entries()].flatMap(
      ([attachmentId, lease]) => lease.webContentsId === webContentsId ? [attachmentId] : []
    )
    const results = await Promise.allSettled(
      attachmentIds.map(async (attachmentId) => await this.detachSession(webContentsId, attachmentId))
    )
    const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length > 0) throw new AggregateError(errors, 'Desktop Session Attachment cleanup failed.')
  }

  private forgetSessionAttachmentOwner(key: string): void {
    const owner = this.sessionAttachmentOwners.get(key)
    if (!owner) return
    for (const attachmentId of owner.attachmentIds) {
      this.sessionAttachmentLeases.delete(attachmentId)
    }
    owner.attachmentIds.clear()
    this.sessionAttachmentOwners.delete(key)
  }

  private hostTransportSequence = 0

  private readonly coreEventObservers = new Map<AgentMuxClientEvent['type'], Set<(hostId: string, event: AgentMuxClientEvent) => void>>()

  private publish(hostId: string, event: AgentMuxClientEvent, connectionWarning?: RuntimeEndpointWarning): void {
    for (const observer of this.coreEventObservers.get(event.type) ?? []) observer(hostId, event)
    const ref = 'run' in event ? event.run : ('evidence' in event ? event.evidence?.run : undefined)
    const runKey = ref ? terminalInputKey(hostId, ref.runId) : undefined
    if (runKey !== undefined && event.type === 'attachment-state') {
      const owner = this.sessionAttachmentOwners.get(runKey)
      if (owner) owner.unavailable = event.state === 'unavailable'
    }
    if (runKey !== undefined && (event.type === 'process-state' || event.type === 'run-removed')) {
      for (const observer of this.toolkitRunObservers.get(runKey) ?? []) observer(event)
    } else if (event.type === 'connection-state') {
      for (const [key, observers] of this.toolkitRunObservers) {
        if (JSON.parse(key)[0] !== hostId) continue
        for (const observer of observers) observer(event)
      }
    }
    const toolkit = runKey === undefined ? undefined : this.toolkitRuns.get(runKey)
    if (runKey !== undefined && (event.type === 'terminal-output' || event.type === 'terminal-snapshot')) {
      if (toolkit) { toolkit(event); return }
      const { runId } = event.run
      if (event.type === 'terminal-output' && event.terminalReplies?.profile !== 'xterm_sixel_with_default_colors') {
        const { startByte, endByte } = event.evidence.outputByteRange
        this.observeTerminalColorOutput(hostId, runId, runKey, event.data, startByte, endByte)
      } else if (event.type === 'terminal-snapshot' && event.run.terminalReplyProfile !== 'xterm_sixel_with_default_colors') {
        // Only new original tail bytes can contain unanswered queries.
        let decoder: TextDecoder | undefined
        for (const chunk of event.replay) {
          if (chunk.endByte <= event.afterByte) continue
          const skip = Math.max(0, event.afterByte - chunk.startByte)
          decoder ??= new TextDecoder()
          const data = decoder.decode(chunk.dataBytes.subarray(skip), { stream: true })
          this.observeTerminalColorOutput(hostId, runId, runKey, data, chunk.startByte + skip, chunk.endByte)
        }
      }
    } else if (event.type === 'agent-session') {
      const queryKey = terminalInputKey(hostId, event.session.run.runId)
      this.readyAgentColorQueryRuns.set(queryKey, event.session.agentSessionId)
      const pending = this.pendingAgentColorQueryReplies.get(queryKey)
      this.pendingAgentColorQueryReplies.delete(queryKey)
      if (pending) {
        void this.replyToAgentColorQuery(
          hostId,
          event.session.agentSessionId,
          event.session.run.runId,
          pending
        )
      }
    } else if (runKey !== undefined && (
      event.type === 'run-removed' ||
      (event.type === 'process-state' && event.state !== 'running')
    )) {
      this.terminalColorQueryRemainders.delete(runKey)
      this.pendingAgentColorQueryReplies.delete(runKey)
      this.readyAgentColorQueryRuns.delete(runKey)
    }
    // 资源采样要知道每个 run 的 pid，而 Core 已经在这条事件里报了它——顺手记下即可，
    // 不新建第二份 pid 台账（第二份会与 Core 漂移，且漂移时不会有任何测试变红）。
    if (event.type === 'process-state' && this.hosts.get(hostId)?.executionHost.kind === 'local') {
      if (event.state === 'running') this.resourceSampler.trackRun(event.run.runId, event.pid, hostId)
      else this.resourceSampler.forgetRun(event.run.runId)
    } else if (event.type === 'run-removed' && this.hosts.get(hostId)?.executionHost.kind === 'local') {
      this.resourceSampler.forgetRun(event.run.runId)
    }
    if (toolkit) { toolkit(event); return }
    let warningChange: RuntimeEndpointWarning | null | undefined
    let endpointObservation: RuntimeEvent['endpointObservation']
    if (event.type === 'session-observation-state') {
      const step = 'Reading Session directory', key = JSON.stringify([hostId, step])
      const diagnostic = event.observation.diagnostic
      const warning: RuntimeEndpointWarning | null = event.observation.state === 'ready' ? null : {
        ...endpointWarning(hostId, step, new AgentMuxError(diagnostic?.message ??
          'The complete Session directory is not confirmed. Exact reads remain available.',
        diagnostic?.code ?? 'HOSTED_SESSION_OBSERVATION_UNCONFIRMED')),
        scope: 'observation', availability: this.hosts.has(hostId) && runtimeOwner(this.hosts.get(hostId)!.client)?.availability === 'connected'
          ? 'connected' : 'unverified', evidence: event.evidence,
        recovery: 'Refresh the original Host Session observation. Existing Sessions, accurate reads and pending operation receipts are retained.'
      }
      if (warning) this.observationWarnings.set(key, warning)
      else this.observationWarnings.delete(key)
      endpointObservation = { step, warning }
      if (event.observation.state === 'ready' && this.endpointWarnings.get(hostId)?.step === RUNTIME_CONNECTION_STEP) {
        this.endpointWarnings.delete(hostId); warningChange = null
      }
    }
    if (event.type === 'control-endpoint-state') {
      const step = CONTROL_ENDPOINT_PUBLICATION_STEP
      const key = JSON.stringify([hostId, step])
      const warning: RuntimeEndpointWarning | null = event.state === 'unavailable' ? {
        hostId, step, scope: 'observation', availability: 'connected',
        code: event.diagnostic.code, message: event.diagnostic.message,
        recovery: 'The original Core owner retries publication automatically. Existing Sessions and accepted connections are retained; new connections may be unavailable until publication is restored.'
      } : null
      if (warning) this.observationWarnings.set(key, warning)
      else this.observationWarnings.delete(key)
      endpointObservation = { step, warning }
    }
    if (event.type === 'connection-state' || event.type === 'connection-observation') {
      const candidate = event.observationOrigin
      const origin = candidate?.kind === 'runtime-connection' && (candidate.boundary === 'consumer-core' || candidate.boundary === 'core-ctxmux')
        ? candidate : undefined
      const step = origin?.boundary === 'consumer-core' ? 'Core control connection' : origin?.boundary === 'core-ctxmux'
        ? 'Core to ctxmux connection' : CONNECTION_OBSERVATION_SOURCE_STEP
      const key = JSON.stringify([hostId, step])
      const warning: RuntimeEndpointWarning | null = origin && event.state === 'restored' && !event.diagnostic ? null : {
        ...(connectionWarning ?? endpointWarning(hostId, step,
          event.diagnostic ? new AgentMuxError(event.diagnostic.message, event.diagnostic.code) :
          new AgentMuxError(origin ? `${step} is ${event.state}. Current Run availability and pending operation receipts are unconfirmed.` :
            'The connection event did not identify its observation boundary. Current Run availability and pending operation receipts remain unconfirmed.',
            origin ? 'RUNTIME_UNAVAILABLE' : 'CONTROL_PROTOCOL_ERROR'))),
        hostId, step, scope: 'observation', availability: origin && event.state === 'restored' ? 'connected' : 'unverified',
        observationOrigin: origin ?? null, evidence: event.evidence,
        recovery: `${origin?.boundary === 'consumer-core' ? "Open this Host’s Connection settings to restore its original Core connection, then refresh the Session observation." : 'Refresh the original Session observation; use this Host’s Connection settings if its Runtime cannot be reached.'} Keep its Host, Run, history and draft; inspect an unconfirmed operation on its original identity before sending again.`
      }
      // Each connection observer clears only its own notice. A semantic lease
      // cannot confirm Native recovery, and a Native reconnect cannot confirm the GUI lease.
      if (warning) this.observationWarnings.set(key, warning)
      else this.observationWarnings.delete(key)
      endpointObservation = { step, warning }
      if (origin?.boundary === 'core-ctxmux' && event.state === 'restored' && !event.diagnostic &&
        this.observationWarnings.delete(JSON.stringify([hostId, CONNECTION_OBSERVATION_SOURCE_STEP]))) {
        endpointObservation.resolvedSteps = [CONNECTION_OBSERVATION_SOURCE_STEP]
      }
      if (origin?.boundary === 'consumer-core' && event.state === 'restored' && !event.diagnostic) {
        this.endpointWarnings.delete(hostId)
        warningChange = null
      }
    }
    // Process events also carry a Run but must reach every client.
    const recipients = runKey !== undefined && terminalEventRunId(event) !== undefined
      ? this.terminalEventReaders.get(runKey)
      : this.clients
    if (!recipients) return
    let projectedEvent = projectDesktopRuntimeEvent(event)
    const route = event.type === 'agent-timeline' && this.timelineRoute(hostId, event.sourceHostId)
    if (route && projectedEvent.type === 'agent-timeline') projectedEvent = { ...projectedEvent, ...route }
    if (projectedEvent.type === 'agent-session') {
      const { session } = projectedEvent
      projectedEvent.session = { ...session, hostId,
        ...(session.toolExecution ? this.workPlacementProjection()(hostId, session.toolExecution) : {}) }
    }
    const runtimeEvent: RuntimeEvent = { type: 'core', hostId, event: projectedEvent,
      ...(event.type === 'connection-state' ? { hostTransport: this.hosts.has(hostId) ? hostTransportSnapshot(this.hosts.get(hostId)!.client) : null, hostTransportSequence: ++this.hostTransportSequence } : {}),
      ...(endpointObservation ? { endpointObservation } : {}),
      ...(warningChange !== undefined ? { endpointWarning: warningChange } : {}) }
    const timelineSource = event.type === 'agent-timeline' ? JSON.stringify([hostId, event.agentSessionId]) : undefined
    let preview: RuntimeEvent | null | undefined
    for (const client of recipients) {
      if (client.isDestroyed()) continue
      try {
        const readers = timelineSource === undefined ? undefined : this.timelineBodyReaders.get(client)
        const usePreview = readers !== undefined && timelineSource !== undefined && !readers.has(timelineSource)
        if (usePreview && preview === undefined && event.type === 'agent-timeline') {
          const projected = agentTimelineAppendPreview(event)
          const turnOutcome = event.mutation.type === 'append' && event.mutation.item.turnOutcome
          preview = projected ? { ...runtimeEvent, event: { ...projected, ...route,
            item: turnOutcome ? { ...projected.item, turnOutcome } : projected.item } } : null
        }
        client.send(SESSION_EVENT_CHANNEL, usePreview && preview ? preview : runtimeEvent)
      } catch (error) {
        console.error('Failed to publish AgentMux Runtime event', error)
      }
    }
  }

  private observeTerminalColorOutput(
    hostId: string, runId: string, key: string, data: string, startByte: number, endByte: number
  ): void {
    const previous = this.terminalColorQueryRemainders.get(key)
    const remainder = previous?.throughByte === startByte ? previous.text : ''
    const scan = scanTerminalOscColorQueries(data, remainder, this.terminalViewColors)
    if (scan?.remainder) this.terminalColorQueryRemainders.set(key, { text: scan.remainder, throughByte: endByte })
    else if (previous) this.terminalColorQueryRemainders.delete(key)
    if (!scan?.replies.length) return
    const replies = scan.replies.join('')
    const readyAgentSessionId = this.readyAgentColorQueryRuns.get(key)
    if (readyAgentSessionId) {
      void this.replyToAgentColorQuery(hostId, readyAgentSessionId, runId, replies)
    } else {
      const pending = `${this.pendingAgentColorQueryReplies.get(key) ?? ''}${replies}`
      if (Buffer.byteLength(pending) <= 4 * 1024) this.pendingAgentColorQueryReplies.set(key, pending)
    }
  }

  private async replyToAgentColorQuery(
    hostId: string,
    agentSessionId: string,
    runId: string,
    data: string
  ): Promise<void> {
    try {
      await this.write({ kind: 'agent', hostId, agentSessionId, run: { runId } }, data, 'terminal-protocol')
    } catch (error) {
      console.error(`Failed to answer Terminal color query for Run ${runId}`, error)
    }
  }
}

function spaceObservationError(error: unknown) {
  return { type: 'error' as const, error: { code: error instanceof AgentMuxError ? error.code : 'SPACE_OBSERVATION_UNAVAILABLE',
    message: error instanceof Error ? error.message : String(error) } }
}

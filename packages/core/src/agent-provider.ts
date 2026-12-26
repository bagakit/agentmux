import type { AgentTerminalFrontendObservation, AgentTerminalFrontendRecoveryRequest } from './agent-terminal-frontend.js'
import type { ProviderConversationChangesContext, ProviderConversationChangesPage } from './session-history-changes.js'
import type { AgentPromptPreparationWaitReason } from './prompt-preparation.js'
import { AgentMuxError } from './errors.js'
import {
  describeLaunchOptions,
  resolveLaunchOptionArgv,
  validateLaunchOptionDeclarations,
  type LaunchOptionDeclaration,
  type LaunchOptionSelection,
  type TakesLaunchValue
} from './agent-launch-option.js'
import {
  createPostureControl,
  normalizeTerminalInteraction,
  normalizeTerminalInteractionCompletion,
  type AgentPostureProtocol,
  type AgentTerminalInteractionProtocol,
  type PostureControlDeclaration
} from './agent-interaction.js'
import { normalizeNativeHook, projectNativeHookToolFields, type AgentNativeHookSpecification } from './hook-normalizer.js'
import type { AgentManagedHookPlan } from './managed-hook-installer.js'
import { createBuiltInAgentProviders } from './providers/index.js'
import type {
  AgentCapabilitySnapshot,
  AgentExecutableObservation,
  AgentCatalogEntry,
  AgentHookStrategy,
  AgentProviderId,
  AgentLaunchPlan,
  AgentMuxInteractionInputPlan,
  AgentMuxInteractionRequest,
  AgentMuxInteractionResponse,
  AgentMuxRunRef,
  AgentNativeSessionHandle,
  AgentPostureInputPlan,
  AgentPromptInputPlan,
  AgentPromptExecution,
  AgentPromptExecutionContext,
  AgentPromptExecutionEvidence,
  AgentProviderSessionStatus,
  AgentNativePromptPredecessor,
  AgentPrivateNativeActor,
  AgentNativePromptInputPlan,
  AgentHookReceipt,
  AgentTerminalScreenSnapshot,
  AgentProviderLaunchContext,
  AgentProviderResumeContext,
  AgentProviderForkContext,
  AgentProviderNativeSessionDiscovery,
  AgentProviderNativeSessionDiscoveryContext,
  AgentProviderNativeSessionListContext,
  AgentOriginalSessionProbe,
  AgentProviderNativeResumeContext,
  AgentNativeSessionCatalog,
  AgentProviderSessionHistoryContext,
  AgentProviderSessionHistoryRecordContext,
  AgentSessionHistoryItem,
  AgentSessionHistoryQuestionAnswer,
  AgentProviderSessionHistoryPage,
  AgentProviderSessionHistoryObservationContext,
  AgentSessionHistoryObservationHandle,
  AgentTerminalHandshake,
  AgentTerminalPromptRenderMatcher,
  NativeHookEnvelope,
  NormalizedHookEvent
} from './types.js'

import type { AgentProviderAcpProbe, AgentProviderAcpProbeContext } from './agent-provider-acp-probe.js'
import { projectFollowUpPage, projectFollowUpPrompts } from './agent-follow-up-prompts.js'
import { SESSION_HISTORY_MAX_PAGE_BYTES } from './session-history.js'

export type AgentExecutableProbe = {
  hasExecutable(executable: string): Promise<boolean>
  /** Optional richer Host observation. Providers keep unsupported capabilities independent of it. */
  observeExecutable?(executable: string): Promise<AgentExecutableObservation>
}

export type AgentManagedHookPlanContext = {
  workspacePath?: string
  env?: Readonly<Record<string, string | undefined>>
  endpoint?: { url: string; token: string }
}

export type AgentProviderHookActivationContext = {
  plan: AgentManagedHookPlan
  workspacePath: string
  command: string
  args: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  signal: AbortSignal
}

export type AgentProviderHookActivation = { active: boolean; code: string; action: string | null }

/** A directory AgentMux itself creates and owns (a Mote or Topic home), never a user Project. */
export type AgentWorkspaceTrustContext = {
  ownedRoot: string
  workspacePath: string
  env: Readonly<Record<string, string>>
  signal?: AbortSignal
}

/** What the Provider's own trust record says after preparation; `unconfirmed` never blocks a launch. */
export type AgentWorkspaceTrustReceipt = {
  status: 'trusted' | 'already-trusted' | 'not-applicable' | 'unconfirmed'
  trustKey: string | null
  configPath: string | null
  code: string
  issue?: string
}

export type AgentProviderHookNormalizationContext = Readonly<{
  nativeHandle?: Readonly<AgentNativeSessionHandle> | undefined
  /** Only the existing durable receipt of this exact Core Run. */
  previousHookReceipt?: Readonly<AgentHookReceipt>
  nativeActivitySourceId?: string | undefined
  nativeSubagents?: Readonly<import('./agent-subagent-state.js').AgentNativeSubagents> | undefined
  /** This Run was started for an exact semantic resume target; Hook observations cannot redirect it. */
  protectedNativeTarget?: boolean
  processNativeHandle?: Readonly<AgentNativeSessionHandle>
  /** A verified member does not attribute Run-bound events without an exact native subject. */
  nativeTargetMembershipOnly?: true
  processNativeChildSessionIds?: readonly string[]
  /** Core witness fact; a diagnostic reason does not authorize semantic attribution. */
  nativeTargetMismatch?: true
  nativeIdentityReason?: string
}>

export type AgentProviderPromptExecutionContext = {
  command?: string
  /** Present only for the executing Core Host's local Runtime-owned process. */
  processId?: number
  /** Exact Provider source being authorized; diagnostics must bind this source. */
  nativeSourceId?: string
  args: readonly string[]
  workspacePath: string
  /** Original private launch-source environment, resolved by the Core owner. */
  env?: Readonly<Record<string, string | undefined>>
  nativeHandle?: Readonly<AgentNativeSessionHandle>
  /** A cold recovery read must observe a complete, unchanged native snapshot. */
  requireCompleteNativeSnapshot?: true
  /** Only the exact current Core Run can consume its pre-resume native evidence. */
  nativePromptPredecessor?: Readonly<AgentNativePromptPredecessor>
  /** Cancellation abandons only this read-only observation, never the Agent. */
  signal?: AbortSignal
}

/** Initialization diagnostics narrow only saved startup delivery. They never grant input. */
export type AgentProviderInputInitialization = {
  state: 'pending' | 'unknown'
  reason: 'directory-trust' | 'authentication' | 'onboarding' | 'permission' | 'hook-trust' | 'upgrade' | 'native-input-unconfirmed' | 'inspection-unavailable'
  source: 'native-protocol' | 'native-configuration' | 'unavailable'
  /** A configuration prerequisite never claims a live native request. */
  scope: 'prerequisite' | 'request' | 'unknown'
}
export type AgentProviderInputInitializationContext = AgentProviderPromptExecutionContext & {
  agentSessionId: string
  run: Readonly<import('./types.js').AgentMuxRunRef>
  purpose: 'initial-input' | 'resumed-input' | 'conversation-start'
  /** Environment observed on this exact original Run process, never current Host defaults. */
  env: Readonly<Record<string, string | undefined>>
}

/** Read-only native body acknowledgement; it does not observe terminal presentation. */
export type AgentProviderPromptPayloadConsumption = {
  prepare(context: AgentProviderPromptExecutionContext, text: string): Promise<Pick<import('./types.js').AgentPromptPayloadConsumption, 'sourceId' | 'baselineId'>>
  read(context: AgentProviderPromptExecutionContext, original: Readonly<import('./types.js').AgentPromptPayloadConsumption>, text: string): Promise<{ receiptId: string } | null>
}

export type AgentProviderPreparedPromptTransport = Readonly<{
  nativeSourceId: string
  /** A fresh check of the original native writer/source, never cached input authorization. */
  verifyCurrentTransport(context: AgentProviderPromptExecutionContext): Promise<boolean>
}>

export type AgentProviderSessionStatusContext = AgentProviderPromptExecutionContext & { signal: AbortSignal }
export type AgentProviderManagedLaunch = {
  plan: AgentLaunchPlan
  managedLaunchRelease?: import('./types.js').AgentManagedLaunchRelease
  nativeActor?: AgentPrivateNativeActor
  /** The original launch has its own machine observation channel. */
  managedHooks?: false
  /** This exact prepared plan carries no input; Core owns its original deferred delivery. */
  promptDelivery?: 'post-launch'
}
export type AgentProviderNativeInputContext = { processId: number; nativeActor: AgentPrivateNativeActor; workspacePath: string; signal: AbortSignal }
/** Provider resolves the actual input channel; a managed frontend actor is only one possible origin. */
export type AgentProviderNativeInputPreparationContext = Omit<AgentProviderNativeInputContext, 'nativeActor'> & {
  /** Local observation inside send only. No request duration if the final check failed. */
  onDispatchTiming?(checkMs: number, requestMs?: number): void
  /** Original Runtime launch address, distinct from the live writer and any client opened today. */
  command?: string
  nativeActor?: AgentPrivateNativeActor
  nativeHandle?: Readonly<AgentNativeSessionHandle>
}
/** Same original actor, never a transcript-derived or newly loaded observer Session. */
export type AgentProviderConfigurationObservationContext = AgentProviderNativeInputPreparationContext & {
  getConfiguration(): import('./agent-configuration.js').AgentConfigurationSnapshot | null
  /** Sequence increases within this watch, including catalog source changes and explicit read barriers. */
  onConfiguration(snapshot: import('./agent-configuration.js').AgentConfigurationObservedSnapshot): void
  /** AGENT_NATIVE_CONFIGURATION_GAP retains the stream; AGENT_CONFIGURATION_OBSERVATION_UNSUPPORTED
   * waits for a different source. Other failures retry locally. */
  onUnavailable(code: string, message: string, source?: { sourceId: string; sequence: number }): void
}
/** Read the frozen original turn through the actor of an already successful native resume. */
export type AgentProviderResumedTurnInterruptionContext = AgentProviderNativeInputContext & {
  nativeHandle: Readonly<AgentNativeSessionHandle>
  previousTurn: Readonly<AgentPromptExecutionEvidence & { nativeTurnId: string }>
}
/** Bounded, verified original Host bytes for one native dispatch. */
export type AgentProviderPromptImage = { dataBase64: string; mimeType: string }
export type AgentProviderPreparedNativeInput = {
  /** Images are accepted by this exact prepared actor and transport. */
  images?: true
  plan: AgentNativePromptInputPlan
  /** Recheck the exact source. Providers whose image support is negotiated report it on this observation. */
  assertCurrent(): Promise<void | { images?: true }>
  /** Called only after Core persists the original claim and correlation. */
  send(prompt: string, plan: AgentNativePromptInputPlan, images?: readonly AgentProviderPromptImage[]): Promise<{ outcome: 'admitted'; turnId: string } |
    { outcome: 'admitted'; queuedSubmissionId: string } | { outcome: 'admitted'; requestId: string } | { outcome: 'not-applied'; errorCode: number }>
  dispose(): void | Promise<void>
}
export type AgentProviderSessionStatusObservationContext = AgentProviderSessionStatusContext & {
  onStatus(status: AgentProviderSessionStatus): void
  /** Already admitted children of this Run that still lack an end observation. */
  unsettledSubagents?: readonly Pick<import('./agent-subagent-state.js').AgentSubagentSession, 'nativeAgentId' | 'hookReceiptId' | 'observedAt'>[]
  /** Previously ended threads can receive more work without a second start hook. */
  settledSubagents?: AgentProviderSessionStatusObservationContext['unsettledSubagents']
  /** Coverage already saved together with this original roster. */
  childCheckpoint?: import('./agent-subagent-state.js').NativeChildCheckpoint
  /** Latest verified observations of already admitted children in one native read.
   * A provider emits a given outcome through just one of these callbacks. */
  onSubagentActivity?(batch: readonly import('./agent-subagent-state.js').NativeChildActivity[],
    checkpoint?: import('./agent-subagent-state.js').NativeChildCheckpoint): void
  /** A successful end from the exact original child source, independent of main-turn status. */
  onSubagentCompletion?(completion: { nativeSessionId: string; nativeAgentId: string; observedAt: number; startReceiptId?: string }): void
  /** Retained child reading failed while the original live observation remains usable. */
  onSubagentRecoveryUnavailable?(message: string): void
  onUnavailable(code: string, message: string): void
}

export type AgentProviderManagedStructured = {
  protocolId: string
  source: 'acp' | 'native-rpc'
  supportsSteering?: true
  selects(choices: LaunchOptionSelection | undefined): boolean
  attach(context: AgentProviderNativeInputContext & { waitForReady?: true }): Promise<import('./acp-adapter.js').AgentMuxAcpBinding>
  prepareInput?(context: AgentProviderNativeInputContext, plan: AgentNativePromptInputPlan): Promise<AgentProviderPreparedNativeInput>
  interrupt?(context: AgentProviderNativeInputContext, nativeSessionId: string, expectedRequestId?: string):
    Promise<void | { kind: 'acp-prompt-cancelled'; requestId: string; observedAt: number }>
}

export type AgentProvider = {
  readonly id: AgentProviderId
  readonly label: string
  readonly executable: string
  readonly catalog: AgentCatalogEntry
  /**
   * 这个 Provider 的原生 hook 声明（rules / subagentTracking / nativeHandle / eventNameSource）。
   *
   * 暴露它是为了让跨 Provider 的守卫能从**注册表**（「有哪些 Provider」的 SSOT）枚举每家的 hook 合同，
   * 而不必在测试里手抄一份「12 个 HOOKS 常量」的 import 清单——那种清单会在新接一家时静默漏掉它。
   */
  readonly hook: AgentNativeHookSpecification
  readonly terminalHandshake?: AgentTerminalHandshake
  readonly terminalPromptRender?: AgentTerminalPromptRenderMatcher
  readonly promptPayloadConsumption?: AgentProviderPromptPayloadConsumption
  /** Read only the exact original native Session/backend. No launch configuration substitutes. */
  readInformation?(context: AgentProviderNativeInputPreparationContext, nativeSessionId: string): Promise<import('./agent-information.js').AgentInformationSnapshot>
  readConfiguration?(context: AgentProviderNativeInputPreparationContext, nativeSessionId: string): Promise<import('./agent-configuration.js').AgentConfigurationSnapshot | null>
  /** Returns the original applied selection. An unconfirmed observation is a historical ACK, not a current projection. */
  setConfiguration?(context: AgentProviderNativeInputPreparationContext, nativeSessionId: string, request: Pick<import('./agent-configuration.js').AgentConfigurationSet, 'configId' | 'value' | 'expectedRevision'> & {
    requestId: string
    /** Already observed same-object choices; the Provider must requalify source and current values. */
    configuration?: import('./agent-configuration.js').AgentConfigurationSnapshot
  }): Promise<import('./agent-configuration.js').AgentConfigurationSnapshot>
  observeConfiguration?(context: AgentProviderConfigurationObservationContext, nativeSessionId: string): Promise<{ dispose(): void }>
  /** This contribution is the native history capability; its absence is explicitly unsupported. */
  discoverNativeSession?(context: AgentProviderNativeSessionDiscoveryContext): Promise<AgentProviderNativeSessionDiscovery | null>
  /** Equal keys guarantee the same catalog for this Provider and workspace within one read. Never used for import. */
  nativeCatalogSource?(env: Readonly<Record<string, string | undefined>>): string
  /** Persisted conversation discovery is independent of a currently managed Run. */
  listNativeSessions?(context: AgentProviderNativeSessionListContext): Promise<Omit<AgentNativeSessionCatalog, 'capabilities'>>
  /** Only a retained locator supplied by Core. Never enumerate, read a transcript body or attempt resume. */
  checkOriginalSession?(context: Pick<AgentProviderSessionHistoryContext, 'source' | 'workspacePath' | 'env' | 'signal'> &
    { transcriptPath: string }): Promise<AgentOriginalSessionProbe>
  /** Offline JSONL history only. A record may omit identity, but malformed or conflicting identities reject the archive. */
  archivedHistory?: {
    roots(env: NodeJS.ProcessEnv): readonly string[]
    identity(record: Record<string, unknown>): string | undefined | null
  }
  /** Recheck only this exact selected source before starting its native resume. */
  assertNativeResumeSource?(context: AgentProviderNativeResumeContext): Promise<void>
  /** Original native recovery cohort; this read grants neither input nor resume authority. */
  recoveryFiles?(context: AgentProviderSessionHistoryContext): Promise<{ files: { id: string; path: string; format: 'file' | 'sqlite' }[]; gaps: string[]; assertCurrent?(): Promise<void> }>
  /** Supplemental original user records behind a frozen page, without moving the reading cursor. */
  readNativeMessageCandidates?(context: AgentProviderSessionHistoryContext & { cursor: string; messageIds: readonly string[] }): Promise<AgentSessionHistoryItem[]>
  readNativeInputCandidates?(context: AgentProviderSessionHistoryContext & { clientCorrelation: string }): Promise<AgentSessionHistoryItem[]>
  /** Optional observation of the pinned native source, without evaluating input or publishing history. */
  readTurnTiming?(context: AgentProviderSessionHistoryContext, timing: (key: string) =>
    { generationMs: number; engineMs?: number } | undefined): Promise<import('./turn-timing.js').AgentTurnTiming>
  readSessionHistoryPage?(context: AgentProviderSessionHistoryContext): Promise<AgentProviderSessionHistoryPage>
  readConversationChanges?(context: ProviderConversationChangesContext): Promise<ProviderConversationChangesPage>
  readSessionHistoryRecord?(context: AgentProviderSessionHistoryRecordContext): Promise<AgentSessionHistoryItem>
  observeSessionHistory?(context: AgentProviderSessionHistoryObservationContext): Promise<AgentSessionHistoryObservationHandle>
  /** Managed configuration is contributed by this object; null means the exact context is unavailable. */
  planManagedHooks?(context: AgentManagedHookPlanContext): AgentManagedHookPlan | null
  inspectHookActivation?(context: AgentProviderHookActivationContext): Promise<AgentProviderHookActivation>
  /** Pre-accept the Provider's folder-trust prompt for an AgentMux-owned home, as a person would. */
  prepareOwnedWorkspaceTrust?(context: AgentWorkspaceTrustContext): Promise<AgentWorkspaceTrustReceipt>
  /** Observe the selected CLI’s ACP endpoint without creating or loading a Session. */
  probeAcp?(context: AgentProviderAcpProbeContext): Promise<AgentProviderAcpProbe>
  managedStructured?: AgentProviderManagedStructured
  probeCapabilities(probe: AgentExecutableProbe, commandOverride?: string): Promise<AgentCapabilitySnapshot>
  buildLaunch(context: AgentProviderLaunchContext): AgentLaunchPlan
  buildResumeLaunch(context: AgentProviderResumeContext): AgentLaunchPlan
  buildForkLaunch?(context: AgentProviderForkContext): AgentLaunchPlan
  /** Original executable has already been probed; this final plan also enters original lifecycle preparation. */
  prepareToolExecutionLaunch?: import('./agent-tool-execution.js').PrepareAgentToolExecutionLaunch
  prepareExecutionHelper?: import('./agent-execution-helper.js').AgentExecutionHelperLaunch
  readManagedLaunchRelease?(command: string, env: Readonly<Record<string, string | undefined>>, workspacePath: string): Promise<import('./types.js').AgentManagedLaunchRelease>
  prepareManagedLaunch?(plan: AgentLaunchPlan, lifecycleOperationId: string, context: { kind: 'create' | 'resume' | 'fork'; workspacePath: string; invocationArgs: readonly string[]; prompt?: string; launchOptions?: import('./agent-launch-option.js').LaunchOptionSelection; originalResume?: { nativeHandle: AgentNativeSessionHandle; launchOptions?: import('./agent-launch-option.js').LaunchOptionSelection } }): Promise<AgentProviderManagedLaunch>
  /** Encode replies from an exact Provider-read record; no caller-supplied display text. */
  planQuestionReply?(record: AgentSessionHistoryItem, answers: readonly AgentSessionHistoryQuestionAnswer[]): string
  /** Read the Provider's own frozen question reply as original structured answers. */
  readQuestionReply?(wire: string): AgentSessionHistoryQuestionAnswer[] | undefined
  /** Qualify this exact operation, independently of healthy terminal input.
   * @see ../../../docs/design/behavior/agent-capabilities-and-messaging.md#输入环境判定与复用边界
   */
  prepareNativeInput?(context: AgentProviderNativeInputPreparationContext, target: { providerId: string; nativeSessionId: string; expectedTurnId?: string; idleOnly?: true; allowIdleQueue?: true }): Promise<AgentProviderPreparedNativeInput>
  observeTerminalFrontend?(context: AgentProviderNativeInputContext & { onFrontend(observation: AgentTerminalFrontendObservation): void; onUnavailable(message: string): void }): Promise<{ dispose(): void }>
  reconnectTerminalFrontend?(context: AgentProviderNativeInputContext & {
    nativeHandle?: Readonly<AgentNativeSessionHandle>
    /** Recheck the original recovery authorization after Provider preparation. */
    assertCurrent(): Promise<void>
  }, request: AgentTerminalFrontendRecoveryRequest): Promise<AgentTerminalFrontendObservation>
  resolveLaunchArgv(selections: LaunchOptionSelection, args?: readonly string[]): string[]
  /** Provider-selected startup policy to retain when reopening the original native conversation. */
  launchOptionsForReopen?(selections: LaunchOptionSelection | undefined): LaunchOptionSelection | undefined
  planPromptInput(prompt: string, context?: { execution?: AgentPromptExecution; currentTerminal?: true }): AgentPromptInputPlan
  /** Presentation-only observation. Input eligibility belongs to machine execution evidence. */
  inspectPromptExecution?(screen: AgentTerminalScreenSnapshot, strategy?: NonNullable<AgentCatalogEntry['capabilities']['promptExecution']>['immediate']): AgentPromptExecutionContext
  /** Complete current composer reason only; this observation never authorizes input. */
  inspectPromptPreparationWait?(screen: AgentTerminalScreenSnapshot, strategy?: NonNullable<AgentCatalogEntry['capabilities']['promptExecution']>['immediate']): AgentPromptPreparationWaitReason | undefined
  verifyPromptExecutionTransport?(context: AgentProviderPromptExecutionContext): Promise<boolean>
  preparePromptExecutionTransport?(context: AgentProviderPromptExecutionContext & { signal: AbortSignal }): Promise<AgentProviderPreparedPromptTransport | null>
  readPromptExecutionEvidence?(context: AgentProviderPromptExecutionContext): Promise<AgentPromptExecutionEvidence | null>
  /** Optional read-only explanation while the original native start remains unconfirmed. */
  readInputInitialization?(context: AgentProviderInputInitializationContext): Promise<AgentProviderInputInitialization>
  /** Prove a completed startup event on the exact live process and retained native conversation. */
  readTerminalStartup?(context: AgentProviderPromptExecutionContext & { signal: AbortSignal }): Promise<{
    nativeSessionId: string
    assertCurrent(): Promise<void>
  } | null>
  /** null is unknown, never unsupported. Retain original activity time; this read does not renew it. */
  readResumedTurnInterruption?(context: AgentProviderResumedTurnInterruptionContext): Promise<AgentPromptExecutionEvidence | null>
  observeSessionStatus?(context: AgentProviderSessionStatusObservationContext): Promise<{ dispose(): void }>
  planInteractionResponse(
    request: AgentMuxInteractionRequest,
    response: AgentMuxInteractionResponse
  ): AgentMuxInteractionInputPlan
  planPostureSet(modeId: string): AgentPostureInputPlan
  normalizeHook(
    envelope: NativeHookEnvelope,
    context: AgentProviderHookNormalizationContext
  ): NormalizedHookEvent
}

export type AgentCatalogSeed = Omit<AgentCatalogEntry, 'readySignal' | 'launchOptions' | 'structuredSession'>

export type AgentProviderDefinition = {
  catalog: Omit<AgentCatalogEntry, 'launchOptions' | 'structuredSession'>
  buildArgs(prompt: string, args: readonly string[]): string[]
  hook: AgentNativeHookSpecification
  launchOptions?: readonly LaunchOptionDeclaration[]
  /** Preserve a Provider's launcher routing prefix when composing native choices. */
  launchOptionStart?(args: readonly string[]): number
  takesLaunchValue?: TakesLaunchValue
  launchOptionsForReopen?: AgentProvider['launchOptionsForReopen']
  terminalHandshake?: AgentTerminalHandshake
  terminalPromptRender?: AgentTerminalPromptRenderMatcher
  promptPayloadConsumption?: AgentProviderPromptPayloadConsumption
  readInformation?: AgentProvider['readInformation']
  readConfiguration?: AgentProvider['readConfiguration']
  setConfiguration?: AgentProvider['setConfiguration']
  discoverNativeSession?: (context: AgentProviderNativeSessionDiscoveryContext) => Promise<AgentProviderNativeSessionDiscovery | null>
  nativeCatalogSource?: AgentProvider['nativeCatalogSource']
  listNativeSessions?: AgentProvider['listNativeSessions']
  archivedHistory?: AgentProvider['archivedHistory']
  checkOriginalSession?: AgentProvider['checkOriginalSession']
  assertNativeResumeSource?: AgentProvider['assertNativeResumeSource']
  recoveryFiles?: AgentProvider['recoveryFiles']
  readNativeMessageCandidates?: AgentProvider['readNativeMessageCandidates']
  readNativeInputCandidates?: AgentProvider['readNativeInputCandidates']
  readTurnTiming?: AgentProvider['readTurnTiming']
  readSessionHistoryPage?: (context: AgentProviderSessionHistoryContext) => Promise<AgentProviderSessionHistoryPage>
  readConversationChanges?: AgentProvider['readConversationChanges']
  readSessionHistoryRecord?: (context: AgentProviderSessionHistoryRecordContext) => Promise<AgentSessionHistoryItem>
  observeSessionHistory?: (context: AgentProviderSessionHistoryObservationContext) => Promise<AgentSessionHistoryObservationHandle>
  planManagedHooks?: (context: AgentManagedHookPlanContext) => AgentManagedHookPlan | null
  inspectHookActivation?: (context: AgentProviderHookActivationContext) => Promise<AgentProviderHookActivation>
  prepareOwnedWorkspaceTrust?: AgentProvider['prepareOwnedWorkspaceTrust']
  probeAcp?: AgentProvider['probeAcp']
  managedStructured?: AgentProviderManagedStructured
  buildResumeArgs?: (
    sessionId: string,
    transcriptPath: string | undefined,
    prompt: string | undefined,
    args: readonly string[]
  ) => string[]
  buildForkArgs?: (
    sessionId: string,
    transcriptPath: string | undefined,
    prompt: string | undefined,
    args: readonly string[]
  ) => string[]
  prepareToolExecutionLaunch?: AgentProvider['prepareToolExecutionLaunch']
  prepareExecutionHelper?: AgentProvider['prepareExecutionHelper']
  readManagedLaunchRelease?: AgentProvider['readManagedLaunchRelease']
  prepareManagedLaunch?: AgentProvider['prepareManagedLaunch']
  planQuestionReply?: AgentProvider['planQuestionReply']
  readQuestionReply?: AgentProvider['readQuestionReply']
  prepareNativeInput?: AgentProvider['prepareNativeInput']
  observeTerminalFrontend?: AgentProvider['observeTerminalFrontend']
  observeConfiguration?: AgentProvider['observeConfiguration']
  reconnectTerminalFrontend?: AgentProvider['reconnectTerminalFrontend']
  planPromptInput?: (prompt: string, context?: { execution?: AgentPromptExecution; currentTerminal?: true }) => AgentPromptInputPlan
  inspectPromptExecution?: (screen: AgentTerminalScreenSnapshot, strategy?: NonNullable<AgentCatalogEntry['capabilities']['promptExecution']>['immediate']) => AgentPromptExecutionContext
  inspectPromptPreparationWait?: AgentProvider['inspectPromptPreparationWait']
  verifyPromptExecutionTransport?: (context: AgentProviderPromptExecutionContext) => Promise<boolean>
  preparePromptExecutionTransport?: AgentProvider['preparePromptExecutionTransport']
  readPromptExecutionEvidence?: (context: AgentProviderPromptExecutionContext) => Promise<AgentPromptExecutionEvidence | null>
  readInputInitialization?: (context: AgentProviderInputInitializationContext) => Promise<AgentProviderInputInitialization>
  readTerminalStartup?: AgentProvider['readTerminalStartup']
  readResumedTurnInterruption?: AgentProvider['readResumedTurnInterruption']
  observeSessionStatus?: (context: AgentProviderSessionStatusObservationContext) => Promise<{ dispose(): void }>
  interaction?: AgentTerminalInteractionProtocol
  posture?: PostureControlDeclaration
}

/**
 * 恢复被拒时附在错误上的细节：一小组机器可读的生命周期事实。
 *
 * 为什么必须有：`INVALID_NATIVE_SESSION_HANDLE` 这一个码此前同时承载**两种完全不同的失败**——
 * 「这个 handle 属于别的 Provider」与「这个 Provider 要 transcript 路径但 hook 没报」。两者该做的事
 * 相反（前者刷新会话，后者等 hook 或换 Provider），可界面只能笼统说一句恢复不了。细节把「卡在哪、
 * 涉及哪个 Provider/handle、下一步该做什么」分开说清。
 *
 * 刻意只放 Provider id、locator 种类、缺了哪个字段这类事实：**绝不放 sessionId、transcript 路径
 * 或 prompt 正文**——它们是用户输入或可定位到用户工作内容的串，而这个 detail 会跨客户端边界。
 */
function resumeRefusalDetail(
  fields: Readonly<Record<string, string | number | boolean | undefined>>
): string {
  return Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(' ')
}

export function resolveAgentExecutable(commandOverride: string | undefined, defaultCommand: string): string {
  const command = commandOverride?.trim() || defaultCommand
  if (!command) throw new AgentMuxError('Agent command cannot be empty.', 'INVALID_AGENT_COMMAND')
  return command
}

/**
 * 把一份已组装好的启动文本按 `promptDelivery` 分成「随启动送」与「起来之后送」两半。
 *
 * 为什么必须是一个共用的纯函数，而不是在两条生命周期路径上各写一遍条件：
 *   1. `buildLaunch`/`buildResumeLaunch` 会**拒绝**给 `post-launch-only` 的 Provider 带任何启动
 *      prompt，所以调用方必须先分流。两处各判一次，就迟早有一处判反——那正是「两条路对同一个
 *      『送得到吗』给不同答案」的经典形状。
 *   2. 分流必须**同时**给出 deferred 那一半。只做「不交给 buildLaunch」而不返回要补送的文本，
 *      等于把静默丢失从 argv 挪到了调用点：用户的原话仍旧只落进时间轴、永不进入进程。
 *
 * 分完之后两半必定恰有一半非空（composed 为空时两半皆空），调用方对 deferred 只有一个正确
 * 处置：起来之后当一条普通 turn 键入。
 */
export function splitLaunchPromptByDelivery(
  catalog: AgentCatalogEntry,
  composed: string
): { atLaunch: string; deferred: string } {
  return catalog.promptDelivery === 'post-launch-only'
    ? { atLaunch: '', deferred: composed }
    : { atLaunch: composed, deferred: '' }
}

/** Reject incomplete new contributions before they can replace a registered Provider. */
function assertManagedHookContribution(contribution: {
  catalog: Pick<AgentCatalogEntry, 'id' | 'hookStrategy'>
  planManagedHooks?: AgentProvider['planManagedHooks']
}): void {
  const strategy = contribution.catalog.hookStrategy
  const declarations = { 'explicit-managed': true, 'launch-carried': false, unmanaged: false } satisfies Record<Extract<AgentHookStrategy, { kind: 'native' }>['installation'], boolean>
  const managed = strategy.kind === 'native' && declarations[strategy.installation]
  if (managed ? typeof contribution.planManagedHooks !== 'function' : contribution.planManagedHooks !== undefined) {
    throw new AgentMuxError(
      `Provider ${contribution.catalog.id} must declare managed Hook planning exactly when its Hook installation is explicit-managed.`,
      'INVALID_AGENT_PROVIDER'
    )
  }
}

/** Pure contribution checks run before registry mutation; they never inspect or revoke a Run. */
function assertProviderContributions(contribution: AgentProviderDefinition | AgentProvider): void {
  assertManagedHookContribution(contribution)
  const { catalog } = contribution
  if (contribution.managedStructured && (contribution.managedStructured.source === 'acp' && catalog.acpStrategy.kind !== 'adapter' || !contribution.prepareManagedLaunch ||
      typeof contribution.managedStructured.attach !== 'function' || typeof contribution.managedStructured.selects !== 'function' ||
      !contribution.managedStructured.protocolId)) {
    throw new AgentMuxError('A managed structured protocol requires matching launch and observation contributions.', 'INVALID_AGENT_PROVIDER')
  }
  if ('id' in contribution && (contribution.id !== catalog.id || contribution.label !== catalog.label ||
      contribution.executable !== catalog.executable)) {
    throw new AgentMuxError('Provider identity must match its catalog.', 'INVALID_AGENT_PROVIDER')
  }
  for (const categories of Object.values(catalog.capabilities.turnOutcomes ?? {})) {
    if (!Array.isArray(categories) || categories.some(value => !['completed', 'failed', 'interrupted'].includes(value)) ||
        new Set(categories).size !== categories.length) {
      throw new AgentMuxError('Turn outcome coverage must name distinct verified result categories.', 'INVALID_AGENT_PROVIDER')
    }
  }
  if (catalog.capabilities.providerResume !== (catalog.resumeStrategy.kind === 'provider-native')) {
    throw new AgentMuxError('Native resume capability and strategy must agree.', 'INVALID_AGENT_PROVIDER')
  }
  if (Boolean(contribution.listNativeSessions) !== Boolean(contribution.assertNativeResumeSource)) {
    throw new AgentMuxError('Native conversation discovery and exact source verification must be contributed together.', 'INVALID_AGENT_PROVIDER')
  }
  if ((contribution.readSessionHistoryRecord || contribution.readConversationChanges || contribution.observeSessionHistory) &&
      !contribution.readSessionHistoryPage) {
    throw new AgentMuxError('Native history details, changes and observation require the original page reader.', 'INVALID_AGENT_PROVIDER')
  }
  if (catalog.capabilities.nativeConversationInput && !contribution.prepareNativeInput) {
    throw new AgentMuxError('Native conversation input requires its exact input contribution.', 'INVALID_AGENT_PROVIDER')
  }
  if (catalog.capabilities.asyncQuestionReply && (!contribution.prepareNativeInput || !contribution.planQuestionReply)) {
    throw new AgentMuxError('Native question replies require input and reply planning contributions.', 'INVALID_AGENT_PROVIDER')
  }
  if (catalog.capabilities.followUpPrompts && !contribution.readSessionHistoryPage) {
    throw new AgentMuxError('Follow-up prompts require an original native reply reader.', 'INVALID_AGENT_PROVIDER')
  }
}

function describeStructuredSession(provider: AgentProvider | AgentProviderDefinition): AgentCatalogEntry['structuredSession'] {
  const transport = provider.managedStructured?.source
  return transport ? { transport, permission: transport === 'acp' ? 'respond' : provider.catalog.capabilities.permission } : undefined
}

function assertRegisteredProvider(provider: AgentProvider): void {
  assertProviderContributions(provider)
  const structured = describeStructuredSession(provider)
  if (structured?.transport !== provider.catalog.structuredSession?.transport || structured?.permission !== provider.catalog.structuredSession?.permission) {
    throw new AgentMuxError('The structured Session declaration must match its registered adapter.', 'INVALID_AGENT_PROVIDER')
  }
  if ((provider.catalog.capabilities.providerResume && typeof provider.buildResumeLaunch !== 'function') ||
      Boolean(provider.catalog.capabilities.providerFork?.current) !== Boolean(provider.buildForkLaunch)) {
    throw new AgentMuxError('Native lifecycle capabilities require their launch contributions.', 'INVALID_AGENT_PROVIDER')
  }
}

export function defineAgentProvider(definition: AgentProviderDefinition): AgentProvider {
  assertProviderContributions(definition)
  const catalogSeed = structuredClone(definition.catalog)
  if (catalogSeed.capabilities.providerResume !== Boolean(definition.buildResumeArgs)) {
    throw new AgentMuxError('Native resume capability and its launch contribution must be declared together.', 'INVALID_AGENT_PROVIDER')
  }
  if (catalogSeed.capabilities.permission === 'respond' && catalogSeed.acpStrategy.kind !== 'adapter' && !definition.interaction && !definition.hook.permissionDecision) {
    throw new AgentMuxError('Permission response capability requires a native response contribution.', 'INVALID_AGENT_PROVIDER')
  }
  if (Boolean(catalogSeed.capabilities.providerFork?.current) !== Boolean(definition.buildForkArgs)) {
    throw new AgentMuxError('Native fork capability and its launch contribution must be declared together.', 'INVALID_AGENT_PROVIDER')
  }
  if (definition.terminalHandshake && (!definition.terminalHandshake.query || !definition.terminalHandshake.response)) {
    throw new AgentMuxError('Agent terminal handshake bytes cannot be empty.', 'INVALID_AGENT_PROVIDER')
  }
  if (
    definition.terminalPromptRender &&
    (!definition.terminalPromptRender.frameStart || !definition.terminalPromptRender.activeComposer || !definition.terminalPromptRender.frameEnd)
  ) {
    throw new AgentMuxError('Agent terminal prompt render matcher cannot be empty.', 'INVALID_AGENT_PROVIDER')
  }
  if (definition.terminalPromptRender && !definition.planPromptInput) {
    throw new AgentMuxError('A terminal prompt-render matcher requires an input planner.', 'INVALID_AGENT_PROVIDER', catalogSeed.id)
  }
  const promptExecution = catalogSeed.capabilities.promptExecution ?? { immediate: 'terminal-submit' as const }
  const immediateStrategy = promptExecution.immediate
  if (immediateStrategy !== 'terminal-submit' && immediateStrategy !== 'interrupt-before-input') {
    throw new AgentMuxError('Provider immediate strategy is invalid.', 'INVALID_AGENT_PROVIDER', catalogSeed.id)
  }
  if (immediateStrategy === 'interrupt-before-input' && (!definition.planPromptInput || !definition.readPromptExecutionEvidence)) {
    throw new AgentMuxError('Provider immediate interruption requires input planning and native execution evidence.', 'INVALID_AGENT_PROVIDER', catalogSeed.id)
  }
  const launchOptionDeclarations = definition.launchOptions ?? []
  validateLaunchOptionDeclarations(catalogSeed.id, launchOptionDeclarations)
  const posture: AgentPostureProtocol | undefined = definition.posture
    ? createPostureControl(definition.posture)
    : undefined
  const structuredSession = describeStructuredSession(definition)
  const catalog: AgentCatalogEntry = {
    ...catalogSeed,
    capabilities: { ...catalogSeed.capabilities,
      ...(definition.readSessionHistoryPage ? { followUpPrompts: 'assistant-reply' as const } : {}),
      promptExecution },
    launchOptions: describeLaunchOptions(launchOptionDeclarations),
    ...(structuredSession ? { structuredSession } : {}),
    ...(posture ? { postureControl: posture.control } : {})
  }
  return {
    id: catalog.id,
    label: catalog.label,
    executable: catalog.executable,
    catalog,
    hook: definition.hook,
    ...(definition.prepareToolExecutionLaunch ? { prepareToolExecutionLaunch: definition.prepareToolExecutionLaunch } : {}),
    ...(definition.prepareExecutionHelper ? { prepareExecutionHelper: definition.prepareExecutionHelper } : {}),
    ...(definition.readManagedLaunchRelease ? { readManagedLaunchRelease: definition.readManagedLaunchRelease } : {}),
    ...(definition.prepareManagedLaunch ? { prepareManagedLaunch: definition.prepareManagedLaunch } : {}),
    ...(definition.launchOptionsForReopen ? { launchOptionsForReopen: definition.launchOptionsForReopen } : {}),
    ...(definition.planQuestionReply ? { planQuestionReply: definition.planQuestionReply } : {}),
    ...(definition.readQuestionReply ? { readQuestionReply: definition.readQuestionReply } : {}),
    ...(definition.prepareNativeInput ? { prepareNativeInput: definition.prepareNativeInput } : {}),
    ...(definition.promptPayloadConsumption ? { promptPayloadConsumption: definition.promptPayloadConsumption } : {}),
    ...(definition.readInformation ? { readInformation: definition.readInformation } : {}),
    ...(definition.readConfiguration ? { readConfiguration: definition.readConfiguration } : {}),
    ...(definition.setConfiguration ? { setConfiguration: definition.setConfiguration } : {}),
    ...(definition.terminalHandshake ? { terminalHandshake: { ...definition.terminalHandshake } } : {}),
    ...(definition.terminalPromptRender ? { terminalPromptRender: { ...definition.terminalPromptRender } } : {}),
    ...(definition.inspectPromptExecution ? { inspectPromptExecution: definition.inspectPromptExecution } : {}),
    ...(definition.inspectPromptPreparationWait ? { inspectPromptPreparationWait: definition.inspectPromptPreparationWait } : {}),
    ...(definition.verifyPromptExecutionTransport ? { verifyPromptExecutionTransport: definition.verifyPromptExecutionTransport } : {}),
    ...(definition.preparePromptExecutionTransport ? { preparePromptExecutionTransport: definition.preparePromptExecutionTransport } : {}),
    ...(definition.readPromptExecutionEvidence ? { readPromptExecutionEvidence: definition.readPromptExecutionEvidence } : {}),
    ...(definition.readInputInitialization ? { readInputInitialization: definition.readInputInitialization } : {}),
    ...(definition.readTerminalStartup ? { readTerminalStartup: definition.readTerminalStartup } : {}),
    ...(definition.readResumedTurnInterruption ? { readResumedTurnInterruption: definition.readResumedTurnInterruption } : {}),
    ...(definition.observeTerminalFrontend ? { observeTerminalFrontend: definition.observeTerminalFrontend } : {}),
    ...(definition.observeConfiguration ? { observeConfiguration: definition.observeConfiguration } : {}),
    ...(definition.reconnectTerminalFrontend ? { reconnectTerminalFrontend: definition.reconnectTerminalFrontend } : {}),
    ...(definition.observeSessionStatus ? { observeSessionStatus: definition.observeSessionStatus } : {}),
    ...(definition.discoverNativeSession ? { discoverNativeSession: definition.discoverNativeSession } : {}),
    ...(definition.nativeCatalogSource ? { nativeCatalogSource: definition.nativeCatalogSource } : {}),
    ...(definition.listNativeSessions ? { listNativeSessions: definition.listNativeSessions } : {}),
    ...(definition.archivedHistory ? { archivedHistory: definition.archivedHistory } : {}),
    ...(definition.checkOriginalSession ? { checkOriginalSession: definition.checkOriginalSession } : {}),
    ...(definition.assertNativeResumeSource ? { assertNativeResumeSource: definition.assertNativeResumeSource } : {}),
    ...(definition.recoveryFiles ? { recoveryFiles: definition.recoveryFiles } : {}),
    ...(definition.readConversationChanges ? { async readConversationChanges(context: ProviderConversationChangesContext) {
      const page = await definition.readConversationChanges!(context)
      const projected = projectFollowUpPage(page, SESSION_HISTORY_MAX_PAGE_BYTES)
      if (!projected.supplementalUpdates) return projected
      const update = projectFollowUpPage({ items: projected.supplementalUpdates }, SESSION_HISTORY_MAX_PAGE_BYTES)
      return { ...projected, supplementalUpdates: update.items }
    } } : {}),
    ...(definition.readNativeMessageCandidates ? { readNativeMessageCandidates: definition.readNativeMessageCandidates } : {}),
    ...(definition.readNativeInputCandidates ? { readNativeInputCandidates: definition.readNativeInputCandidates } : {}),
    ...(definition.readTurnTiming ? { readTurnTiming: definition.readTurnTiming } : {}),
    ...(definition.readSessionHistoryPage ? { async readSessionHistoryPage(context: AgentProviderSessionHistoryContext) {
      return projectFollowUpPage(await definition.readSessionHistoryPage!(context), SESSION_HISTORY_MAX_PAGE_BYTES)
    } } : {}),
    ...(definition.readSessionHistoryRecord ? { async readSessionHistoryRecord(context: AgentProviderSessionHistoryRecordContext) {
      return projectFollowUpPrompts(await definition.readSessionHistoryRecord!(context))
    } } : {}),
    ...(definition.observeSessionHistory ? { observeSessionHistory: definition.observeSessionHistory } : {}),
    ...(definition.planManagedHooks ? { planManagedHooks: definition.planManagedHooks } : {}),
    ...(definition.inspectHookActivation ? { inspectHookActivation: definition.inspectHookActivation } : {}),
    ...(definition.probeAcp ? { probeAcp: definition.probeAcp } : {}),
    ...(definition.managedStructured ? { managedStructured: definition.managedStructured } : {}),
    ...(definition.prepareOwnedWorkspaceTrust ? { prepareOwnedWorkspaceTrust: definition.prepareOwnedWorkspaceTrust } : {}),
    ...(definition.buildForkArgs ? { buildForkLaunch(context: AgentProviderForkContext): AgentLaunchPlan {
      const handle = context.nativeHandle
      if (handle.kind !== 'provider' || handle.providerId !== catalog.id) {
        throw new AgentMuxError('Native fork source does not belong to this Provider.', 'INVALID_NATIVE_SESSION_HANDLE')
      }
      const prompt = context.prompt?.trim() ? context.prompt : undefined
      if (prompt && catalog.promptDelivery === 'post-launch-only') {
        throw new AgentMuxError(`${catalog.label} cannot receive a prompt at launch; fork it first, then submit the prompt.`, 'AGENT_LAUNCH_PROMPT_UNSUPPORTED')
      }
      return { command: resolveAgentExecutable(context.commandOverride, catalog.executable),
        args: definition.buildForkArgs!(handle.sessionId, handle.transcriptPath, prompt, context.args), env: { ...context.env } }
    } } : {}),
    async probeCapabilities(probe, commandOverride) {
      const command = resolveAgentExecutable(commandOverride, catalog.executable)
      const observation = await probe.observeExecutable?.(command)
      return {
        providerId: catalog.id,
        executable: command,
        installed: observation ? observation.availability === 'available' : await probe.hasExecutable(command),
        ...(observation ? { executableObservation: observation } : {}),
        capabilities: structuredClone(catalog.capabilities)
      }
    },
    buildLaunch(context) {
      const prompt = context.prompt.trim() ? context.prompt : ''
      // 「送不到」必须在此刻响亮地失败，绝不能让 buildArgs 静静把 prompt 丢掉：那会让用户的原话
      // 只落进 timeline 而永不进入进程，且界面上一切正常——正是最难发现的一类数据丢失。
      // 这条不是「以后再修」的占位：这个 CLI 的交互 UI 没有带 prompt 启动的入口（见对应 Provider
      // 模块的出处），所以启动期送达在它这里根本不存在，而不是还没接。
      if (prompt && catalog.promptDelivery === 'post-launch-only') {
        throw new AgentMuxError(
          `${catalog.label} cannot receive a prompt at launch; start it first, then submit the prompt.`,
          'AGENT_LAUNCH_PROMPT_UNSUPPORTED',
          // prompt 是用户内容，只报长度不报正文。
          `providerId=${catalog.id} promptDelivery=${catalog.promptDelivery} promptLength=${prompt.length}`
        )
      }
      return {
        command: resolveAgentExecutable(context.commandOverride, catalog.executable),
        args: definition.buildArgs(prompt, context.args),
        env: { ...context.env }
      }
    },
    buildResumeLaunch(context) {
      if (!definition.buildResumeArgs || catalog.resumeStrategy.kind === 'none') {
        throw new AgentMuxError(
          `${catalog.label} does not support provider-native resume.`,
          'AGENT_RESUME_UNSUPPORTED',
          resumeRefusalDetail({
            providerId: catalog.id,
            resumeStrategy: catalog.resumeStrategy.kind,
            // 声明与实现分开报：只缺实现是 Provider 模块的 bug，声明为 none 则是这个 CLI 本来就不支持。
            declaresResume: catalog.capabilities.providerResume,
            hasResumeBuilder: Boolean(definition.buildResumeArgs),
            reason: catalog.resumeStrategy.kind === 'none' ? 'provider-has-no-native-resume' : 'resume-builder-missing'
          })
        )
      }
      const handle = context.nativeHandle
      if (handle.kind !== 'provider' || handle.providerId !== catalog.id) {
        throw new AgentMuxError(
          'Native session handle does not belong to this provider.',
          'INVALID_NATIVE_SESSION_HANDLE',
          resumeRefusalDetail({
            expectedProviderId: catalog.id,
            handleKind: handle.kind,
            // handle 上的 providerId 是 Provider 标识而非用户内容，可以安全带出去；sessionId 不带。
            handleProviderId: handle.kind === 'provider' ? handle.providerId : undefined,
            reason: handle.kind === 'provider' ? 'handle-provider-mismatch' : 'handle-not-provider-native'
          })
        )
      }
      const resumePrompt = context.prompt?.trim() ? context.prompt : undefined
      // 恢复路径同理：`post-launch-only` 的 CLI 在续跑时也没有随启动带 prompt 的入口。
      // 这里必须与 buildLaunch 判得一样——两条路对同一个「送得到吗」的问题给不同答案，
      // 就是下一个只在其中一条路上出现的静默丢失。
      if (resumePrompt && catalog.promptDelivery === 'post-launch-only') {
        throw new AgentMuxError(
          `${catalog.label} cannot receive a prompt at launch; resume it first, then submit the prompt.`,
          'AGENT_LAUNCH_PROMPT_UNSUPPORTED',
          `providerId=${catalog.id} promptDelivery=${catalog.promptDelivery} promptLength=${resumePrompt.length}`
        )
      }
      return {
        command: resolveAgentExecutable(context.commandOverride, catalog.executable),
        args: definition.buildResumeArgs(
          handle.sessionId,
          handle.transcriptPath,
          resumePrompt,
          context.args
        ),
        env: { ...context.env }
      }
    },
    resolveLaunchArgv(selections, args = []) {
      return resolveLaunchOptionArgv(catalog.id, launchOptionDeclarations, selections, args,
        definition.takesLaunchValue, definition.launchOptionStart?.(args))
    },
    planPromptInput(prompt, context) {
      const immediate = context?.execution === 'immediate'
      const direct = immediate && immediateStrategy === 'terminal-submit'
      // Direct submission uses the ordinary encoder. It cannot introduce preparation actions.
      const plan = definition.planPromptInput?.(prompt, direct ? undefined : context) ?? { kind: 'single-phase' as const, data: `${prompt}\r` }
      if (plan.kind === 'render-then-submit' && !definition.terminalPromptRender) {
        throw new AgentMuxError('The input plan requires a terminal prompt-render matcher.', 'INVALID_AGENT_PROVIDER', catalog.id)
      }
      if (plan.kind === 'payload-then-submit' && (!definition.promptPayloadConsumption || !plan.payload || !plan.payloadText ||
          !plan.submit || !Number.isSafeInteger(plan.minimumSubmitDelayMs) || plan.minimumSubmitDelayMs < 0 || plan.minimumSubmitDelayMs > 10_000)) {
        throw new AgentMuxError('The input plan requires native payload consumption and a bounded protocol interval.', 'INVALID_AGENT_PROVIDER', catalog.id)
      }
      if (direct && plan.kind === 'render-then-submit' && plan.prepare) {
        throw new AgentMuxError('Current terminal input cannot add preparation actions.', 'INVALID_AGENT_PROVIDER', catalog.id)
      }
      if (immediate && !direct && (immediateStrategy !== 'interrupt-before-input' || plan.kind !== 'render-then-submit' || !plan.prepare)) {
        throw new AgentMuxError(`${catalog.label} has no safe native immediate input plan. The message and healthy Run are retained; ordinary terminal input remains available.`,
          'AGENT_PROMPT_IMMEDIATE_UNSUPPORTED')
      }
      return plan
    },
    planInteractionResponse(request, response) {
      if (!definition.interaction) {
        throw new AgentMuxError(`${catalog.label} does not support semantic terminal interactions.`, 'AGENT_INTERACTION_UNSUPPORTED')
      }
      return definition.interaction.planResponse(request, response)
    },
    planPostureSet(modeId) {
      if (!posture) {
        throw new AgentMuxError(`${catalog.label} does not expose a live posture control.`, 'AGENT_POSTURE_UNSUPPORTED')
      }
      return posture.planSet(modeId)
    },
    normalizeHook(envelope, context) {
      if (envelope.providerId !== catalog.id) {
        throw new AgentMuxError('Hook event does not belong to this provider.', 'HOOK_PROVIDER_MISMATCH')
      }
      const previous = context.previousHookReceipt
      const correlationContext = previous && (previous.agentSessionId !== envelope.agentSessionId ||
        previous.providerId !== envelope.providerId || previous.run.runId !== envelope.runId)
        ? { ...(context.nativeHandle ? { nativeHandle: context.nativeHandle } : {}) } : context
      const normalized = normalizeNativeHook(definition.hook, envelope, correlationContext)
      const resolvedEnvelope = envelope.eventName === normalized.eventName
        ? envelope
        : { ...envelope, eventName: normalized.eventName }
      const mainInteraction = normalized.mainSubject ? definition.interaction : undefined
      const toolFields = projectNativeHookToolFields(definition.hook, normalized.eventName, resolvedEnvelope.payload ?? {})
      const interaction = mainInteraction
        ? normalizeTerminalInteraction(resolvedEnvelope, normalized.status.observedAt, mainInteraction, toolFields,
          definition.hook.resolveInteractionToolCallId?.(normalized.eventName, resolvedEnvelope.payload ?? {}, correlationContext), normalized.lifecycleEvent)
        : undefined
      const interactionCompletion = mainInteraction
        ? normalizeTerminalInteractionCompletion(resolvedEnvelope, normalized.status.observedAt, mainInteraction, toolFields) : undefined
      return { ...normalized, ...(interaction ? { interaction } : {}),
        ...(interactionCompletion ? { interactionCompletion } : {}) }
    }
  }
}

export const BUILT_IN_AGENT_PROVIDERS: readonly AgentProvider[] = createBuiltInAgentProviders(defineAgentProvider)

export class AgentProviderRegistry {
  private readonly providers = new Map<AgentProviderId, AgentProvider>()

  constructor(providers: readonly AgentProvider[] = BUILT_IN_AGENT_PROVIDERS) {
    this.registerAll(providers)
  }

  register(provider: AgentProvider): void {
    this.registerAll([provider])
  }

  /** Reject the whole contribution before making any of its Providers discoverable. */
  registerAll(providers: readonly AgentProvider[]): void {
    const ids = new Set(this.providers.keys())
    for (const provider of providers) {
      assertRegisteredProvider(provider)
      if (ids.has(provider.id)) {
        throw new AgentMuxError(`Agent provider already registered: ${provider.id}`, 'DUPLICATE_PROVIDER')
      }
      ids.add(provider.id)
    }
    for (const provider of providers) this.providers.set(provider.id, provider)
  }

  replace(provider: AgentProvider): void {
    assertRegisteredProvider(provider)
    this.providers.set(provider.id, provider)
  }

  unregister(id: AgentProviderId): void { this.providers.delete(id) }

  find(id: AgentProviderId): AgentProvider | undefined {
    return this.providers.get(id)
  }

  get(id: AgentProviderId): AgentProvider {
    const provider = this.find(id)
    if (!provider) throw new AgentMuxError(`Unknown agent provider: ${id}`, 'UNKNOWN_PROVIDER')
    return provider
  }

  list(): AgentProvider[] { return [...this.providers.values()] }

  catalog(): AgentCatalogEntry[] {
    return this.list().map((provider) => structuredClone(provider.catalog))
  }
}

export {
  BRACKETED_PASTE_START,
  BRACKETED_PASTE_END,
  sanitizeBracketedPasteText,
  wrapBracketedPasteText,
  buildPromptInputPayload
} from './providers/shared.js'

import { prepareCodexToolExecutionLaunch } from './codex-tool-execution-launch.js'
import { prepareCodexExecutionHelper } from './codex-execution-helper.js'
import { codexProvider } from '@agentmux/providers/codex/provider'
import { observeCodexTerminalFrontend, reconnectCodexTerminalFrontend } from './codex-managed-frontend.js'
import { readCodexPromptExecutionEvidence, createCodexPromptExecutionTransportVerifier } from './codex-prompt-execution-evidence.js'
import { readCodexResumedTurnInterruption } from './codex-resumed-turn-interruption.js'
import { readCodexInformation } from './codex-information.js'
import { readCodexConfiguration, setCodexConfiguration } from './codex-configuration.js'
import { observeCodexConfiguration } from './codex-configuration-observer.js'
import { basename } from 'node:path'
import { codexHome, codexTranscriptRoots, createCodexNativeCatalog, isCodexRollout } from '@agentmux/providers/codex/native-catalog'
import { assertNativeCatalogPath, checkOriginalNativeFile, nativeCatalogFiles, nativeCatalogIssue, readNativeCatalogFile } from './native-session-catalog-files.js'
import { AgentMuxError } from '../errors.js'
import { createCodexPromptTransportPreparation } from './codex-prompt-transport-preparation.js'
import { inspectCodexPromptExecution } from './codex-prompt-execution.js'
import { observeCodexSessionStatus } from './codex-session-status.js'
import { prepareCodexManagedLaunch, prepareCodexNativeInput, readCodexManagedLaunchRelease } from './codex-native-input.js'
import { normalizeNativeSessionId } from '../agent-native-locator.js'
import { inspectCodexHookActivation, withCodexLaunchHooks } from './codex-hook-services.js'
import { codexMainNativeRecord } from '@agentmux/providers/codex/native-record-role'
import { observeNativeJsonlHistory } from '../native-history-source-observer.js'
import { codexQuestionAnswers, discoverAppServerNativeSession, planCodexQuestionReply, readAppServerSessionHistoryPage,
  readAppServerSessionHistoryRecord } from './app-server.js'
import { readCodexMessageCandidates, readCodexInputCandidates, readCodexTurnTiming, readCodexSavedSessionHistoryPage, readCodexSavedSessionHistoryRecord, readCodexSavedConversationChanges } from './codex-history-reader.js'
import { createNumberedTerminalInteractionProtocol } from '../agent-interaction.js'
import type { AgentProvider, AgentProviderDefinition } from '../agent-provider.js'
import { formatHookToolOutput } from '../hook-tool-outcome.js'
import { buildPromptInputPayload, catalog, hookToolFields, sanitizeBracketedPasteText } from './shared.js'

type ProviderFactory = (definition: AgentProviderDefinition) => AgentProvider

const { listCodexNativeSessions, assertCodexNativeResumeSource, codexRecoveryFiles } = createCodexNativeCatalog({
  AgentMuxError, normalizeNativeSessionId, assertNativeCatalogPath, nativeCatalogFiles, nativeCatalogIssue, readNativeCatalogFile
})

export function createCodexProvider(defineAgentProvider: ProviderFactory): AgentProvider {
  const { catalog: seed, interaction, withHookIssue, ...contribution } = codexProvider({
    buildPromptInputPayload, formatHookToolOutput, hookToolFields, normalizeNativeSessionId,
    sanitizeBracketedPasteText, withCodexLaunchHooks
  })
  const verifyPromptExecutionTransport = createCodexPromptExecutionTransportVerifier()
  const provider = defineAgentProvider({
    ...contribution,
    catalog: catalog(seed),
    interaction: createNumberedTerminalInteractionProtocol(interaction),
    prepareToolExecutionLaunch: (plan, context) => prepareCodexToolExecutionLaunch(plan, { workspacePath: context.binding.workspacePath, url: context.url }, { launchWorkspacePath: context.launchWorkspacePath, ...(context.invocation ? { invocation: context.invocation } : {}) }),
    prepareExecutionHelper: prepareCodexExecutionHelper,
    readManagedLaunchRelease: readCodexManagedLaunchRelease,
    prepareManagedLaunch: prepareCodexManagedLaunch,
    prepareNativeInput: prepareCodexNativeInput,
    readInformation: readCodexInformation,
    readConfiguration: readCodexConfiguration,
    setConfiguration: setCodexConfiguration,
    observeConfiguration: observeCodexConfiguration,
    planQuestionReply: planCodexQuestionReply,
    readQuestionReply: wire => codexQuestionAnswers([{ type: 'text', text: wire }]),
    observeTerminalFrontend: observeCodexTerminalFrontend,
    reconnectTerminalFrontend: reconnectCodexTerminalFrontend,
    inspectPromptExecution: inspectCodexPromptExecution,
    verifyPromptExecutionTransport,
    preparePromptExecutionTransport: createCodexPromptTransportPreparation(verifyPromptExecutionTransport),
    readPromptExecutionEvidence: readCodexPromptExecutionEvidence,
    readResumedTurnInterruption: readCodexResumedTurnInterruption,
    observeSessionStatus: observeCodexSessionStatus,
    discoverNativeSession: context => discoverAppServerNativeSession(context, 'codex', codexMainNativeRecord),
    nativeCatalogSource: codexHome,
    listNativeSessions: listCodexNativeSessions,
    archivedHistory: {
      roots: codexTranscriptRoots,
      identity(record) {
        if (record.type !== 'session_meta') return undefined
        const payload = record.payload as Record<string, unknown> | undefined
        return payload && typeof payload.id === 'string' && codexMainNativeRecord(payload) ? payload.id : null
      }
    },
    async checkOriginalSession({ transcriptPath, env, signal }) {
      const file = basename(transcriptPath)
      if (!isCodexRollout(file)) return 'unconfirmed'
      return checkOriginalNativeFile(transcriptPath, codexTranscriptRoots(env), signal)
    },
    assertNativeResumeSource: assertCodexNativeResumeSource,
    readConversationChanges: readCodexSavedConversationChanges,
    readNativeMessageCandidates: readCodexMessageCandidates,
    readNativeInputCandidates: readCodexInputCandidates,
    readTurnTiming: readCodexTurnTiming,
    readSessionHistoryPage: context => context.transcriptPath ? readCodexSavedSessionHistoryPage(context) : readAppServerSessionHistoryPage(context),
    recoveryFiles: codexRecoveryFiles,
    readSessionHistoryRecord: context => context.transcriptPath ? readCodexSavedSessionHistoryRecord(context) : readAppServerSessionHistoryRecord(context),
    observeSessionHistory: observeNativeJsonlHistory,
    inspectHookActivation: inspectCodexHookActivation,
  })
  return { ...provider,
    buildLaunch: context => withHookIssue(provider.buildLaunch(context), context.args),
    buildResumeLaunch: context => withHookIssue(provider.buildResumeLaunch(context), context.args),
    buildForkLaunch: context => withHookIssue(provider.buildForkLaunch!(context), context.args)
  }
}

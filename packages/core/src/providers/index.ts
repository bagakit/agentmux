import type { AgentProvider, AgentProviderDefinition } from '../agent-provider.js'
import { antigravityProvider, antigravityAcp, acceptsAntigravityV1VersionTwo } from '@agentmux/providers/antigravity/provider'
import { formatHookToolOutput } from '../hook-tool-outcome.js'
import { antigravityNativeHistory } from '@agentmux/providers/antigravity/native-history'
import { antigravityNativeSession } from '@agentmux/providers/antigravity/native-session'
import { AgentMuxError } from '../errors.js'
import { nativeProcessBirth, nativeProcessFiles } from '../agent-native-process.js'
import { observeNativeJsonlHistory } from '../native-history-source-observer.js'
import { NativeJsonlHistoryReader, readNativeConversationChanges, readNativeHistoryBytes } from '../native-jsonl-history-reader.js'
import { isNativeText, nativeJsonStringify, nativeTextConcat, nativeTextHasSpeech, nativeTextJoin, nativeTextBase64, nativeTextTrim, type NativeText } from '../native-history-value.js'
import { nativeTextBetween } from '../native-history-source.js'
import type { ProviderConversationChangesContext, ProviderConversationChangesPage } from '../session-history-changes.js'
import { SESSION_HISTORY_MAX_PAGE_BYTES } from '../session-history.js'
import type { AgentProviderSessionHistoryContext, AgentProviderSessionHistoryObservationContext, AgentSessionHistoryItem } from '../types.js'
import { executionEnvironmentValue, executionHomeDirectory, executionPath, executionTemporaryDirectory } from './execution-environment.js'
import { buildPromptInputPayload, catalog, hookCommandTimeout, hookToolFields, inspectHookDisableSetting, runScopedHookCommand } from './shared.js'
import { createClaudeProvider } from './claude.js'
import { createCodexProvider } from './codex.js'
import { withGrokFailureNotice } from './grok.js'
import { copilotProvider } from '@agentmux/providers/copilot/provider'
import { normalizeNativeSessionId } from '../agent-native-locator.js'
import { createCursorProvider } from './cursor-adapter.js'
import { droidProvider } from '@agentmux/providers/droid/provider'
import { droidNativeHistory } from '@agentmux/providers/droid/native-history'
import { geminiProvider } from '@agentmux/providers/gemini/provider'
import { grokAcp, grokProvider } from '@agentmux/providers/grok/provider'
import { observeGrokSessionHistory, readGrokSessionHistoryPage, readGrokConversationChanges, readGrokSessionHistoryRecord, grokRecoveryFiles,
  observeGrokSessionStatus, readGrokPromptExecutionEvidence, readGrokTerminalStartup } from './grok-history.js'
import { readGrokInputInitialization } from '@agentmux/providers/grok/input-initialization'
import { createHermesProvider } from './hermes.js'
import { kimiProvider } from '@agentmux/providers/kimi/provider'
import { kimiNativeHistory } from '@agentmux/providers/kimi/native-history'
import { createOpenCodeProvider } from './opencode.js'
import { createPiProvider } from './pi.js'
import { withManagedAcp } from './managed-acp.js'
import { dshAcp, dshProvider } from '@agentmux/providers/dsh/provider'
import { fxAcp, fxProvider } from '@agentmux/providers/fx/provider'
import { kiroAcp, kiroProvider } from '@agentmux/providers/kiro/provider'
import { ompAcp, ompProvider } from '@agentmux/providers/omp/provider'
import { traexProvider } from '@agentmux/providers/traex/provider'
import { qwenCode } from '@agentmux/providers/qwen-code/provider'
import { goose } from '@agentmux/providers/goose/provider'
import { cline } from '@agentmux/providers/cline/provider'
import { auggie } from '@agentmux/providers/auggie/provider'
import { codebuddy } from '@agentmux/providers/codebuddy/provider'
import { devin } from '@agentmux/providers/devin/provider'
import { kilo } from '@agentmux/providers/kilo/provider'
import { qoder } from '@agentmux/providers/qoder/provider'
import { autohand } from '@agentmux/providers/autohand/provider'
import { muse } from '@agentmux/providers/muse/provider'
import { mistralVibe } from '@agentmux/providers/mistral-vibe/provider'
import { amp } from '@agentmux/providers/amp/provider'
import { mimoCode } from '@agentmux/providers/mimo-code/provider'
import { minimaxCode } from '@agentmux/providers/minimax-code/provider'
import { opencode2 } from '@agentmux/providers/opencode2/provider'
import { discoverAppServerNativeSession, readAppServerSessionHistoryPage } from './app-server.js'

export type ProviderFactory = (definition: AgentProviderDefinition) => AgentProvider

const historyServices = { AgentMuxError, NativeJsonlHistoryReader, isNativeText, nativeJsonStringify, nativeTextConcat }


function createAntigravityProvider(defineAgentProvider: ProviderFactory): AgentProvider {
  const { catalog: seed, planLocalHooks, terminalSettingsArgs, ...provider } = antigravityProvider({
    AgentMuxError, formatHookToolOutput, hookToolFields, hookCommandTimeout, runScopedHookCommand, buildPromptInputPayload
  })
  const { readAntigravitySessionHistoryPage, readAntigravityConversationChanges } =
    antigravityNativeHistory<NativeText, AgentProviderSessionHistoryContext, AgentSessionHistoryItem,
      ProviderConversationChangesContext, ProviderConversationChangesPage, NativeJsonlHistoryReader>({
      ...historyServices, nativeTextHasSpeech, nativeTextTrim, nativeTextBetween, readNativeConversationChanges,
      supplementalByteBudget: Math.floor(SESSION_HISTORY_MAX_PAGE_BYTES / 2)
    })
  const { discoverAntigravityNativeSession, observeAntigravitySessionHistory } =
    antigravityNativeSession<AgentProviderSessionHistoryObservationContext>({
      AgentMuxError, nativeProcessBirth, nativeProcessFiles, observeNativeJsonlHistory
    })
  const managed = withManagedAcp({
    ...provider,
    catalog: catalog(seed),
    planManagedHooks: ({ env, workspacePath }) => planLocalHooks(executionPath(executionHomeDirectory(env), workspacePath)),
    discoverNativeSession: discoverAntigravityNativeSession,
    readSessionHistoryPage: readAntigravitySessionHistoryPage,
    readConversationChanges: readAntigravityConversationChanges,
    observeSessionHistory: observeAntigravitySessionHistory
  }, { ...antigravityAcp, selectsAcp: choices => choices?.interaction === 'acp', acceptsV1VersionTwo: acceptsAntigravityV1VersionTwo,
    ownerEntry: new URL('./antigravity-acp-owner.js', import.meta.url) })
  return defineAgentProvider({
    ...managed,
    prepareManagedLaunch(plan, operationId, context) {
      const args = terminalSettingsArgs(plan.args, context.launchOptions?.interaction)
      return managed.prepareManagedLaunch!(args === undefined ? plan : { ...plan, args }, operationId, context)
    }
  })
}

const hookServices = { formatHookToolOutput, hookCommandTimeout, hookToolFields, runScopedHookCommand,
  executionEnvironmentValue, executionHomeDirectory, executionPath }

/** Composition-only list. Provider-specific definitions live in their own modules. */
export function createBuiltInAgentProviders(defineAgentProvider: ProviderFactory): readonly AgentProvider[] {
  const gemini = geminiProvider({ ...hookServices, executionTemporaryDirectory })
  const copilot = copilotProvider({ ...hookServices, normalizeNativeSessionId })
  const grok = grokProvider({ ...hookServices, normalizeNativeSessionId })
  const kimi = kimiProvider(hookServices)
  const { hookDisableKey, ...droid } = droidProvider(hookServices)
  const { readKimiSessionHistoryPage } = kimiNativeHistory<NativeText, AgentProviderSessionHistoryContext, AgentSessionHistoryItem>({
    ...historyServices, readNativeHistoryBytes
  })
  const { readDroidSessionHistoryPage, readDroidSessionHistoryRecord } =
    droidNativeHistory<NativeText, AgentProviderSessionHistoryContext, AgentSessionHistoryItem>({
      ...historyServices, nativeTextJoin, nativeTextHasSpeech, nativeTextBase64
    })
  return [
    createCodexProvider(defineAgentProvider),
    createClaudeProvider(defineAgentProvider),
    defineAgentProvider({ ...traexProvider, catalog: catalog(traexProvider.catalog),
      discoverNativeSession: context => discoverAppServerNativeSession(context, 'traex'),
      readSessionHistoryPage: readAppServerSessionHistoryPage, observeSessionHistory: observeNativeJsonlHistory }),
    createHermesProvider(defineAgentProvider),
    createPiProvider(defineAgentProvider),
    withGrokFailureNotice(defineAgentProvider(withManagedAcp({ ...grok, catalog: catalog(grok.catalog),
      readSessionHistoryPage: readGrokSessionHistoryPage,
      recoveryFiles: grokRecoveryFiles,
      readSessionHistoryRecord: readGrokSessionHistoryRecord,
      observeSessionHistory: observeGrokSessionHistory,
      readConversationChanges: readGrokConversationChanges,
      readInputInitialization: readGrokInputInitialization,
      readTerminalStartup: readGrokTerminalStartup,
      observeSessionStatus: observeGrokSessionStatus,
      readPromptExecutionEvidence: readGrokPromptExecutionEvidence }, {
      ...grokAcp, ownerEntry: new URL('./grok-acp-owner.js', import.meta.url), supportsSteering: true
    }))),
    defineAgentProvider({ ...gemini, catalog: catalog(gemini.catalog) }),
    createAntigravityProvider(defineAgentProvider),
    createCursorProvider(defineAgentProvider),
    defineAgentProvider({ ...kimi, catalog: catalog(kimi.catalog), readSessionHistoryPage: readKimiSessionHistoryPage }),
    defineAgentProvider({ ...droid, catalog: catalog(droid.catalog),
      readSessionHistoryPage: readDroidSessionHistoryPage, readSessionHistoryRecord: readDroidSessionHistoryRecord,
      inspectHookActivation: context => inspectHookDisableSetting(context, hookDisableKey) }),
    defineAgentProvider({ ...copilot, catalog: catalog(copilot.catalog) }),
    createOpenCodeProvider(defineAgentProvider),
    defineAgentProvider(withManagedAcp({ ...dshProvider, catalog: catalog(dshProvider.catalog) }, dshAcp)),
    defineAgentProvider(withManagedAcp({ ...fxProvider, catalog: catalog(fxProvider.catalog) }, fxAcp)),
    defineAgentProvider(withManagedAcp({ ...kiroProvider, catalog: catalog(kiroProvider.catalog) }, kiroAcp)),
    defineAgentProvider(withManagedAcp({ ...ompProvider, catalog: catalog(ompProvider.catalog) }, {
      ...ompAcp, ownerEntry: new URL('./omp-acp-owner.js', import.meta.url)
    })),
    ...[
      qwenCode, goose, cline, auggie, codebuddy, devin,
      kilo, qoder, autohand, muse, mistralVibe, amp,
      mimoCode, minimaxCode, opencode2
    ].map(({ provider, acp }) => defineAgentProvider(withManagedAcp({ ...provider, catalog: catalog(provider.catalog) }, acp)))
  ]
}

export { createClaudeProvider } from './claude.js'
export { createCodexProvider } from './codex.js'
export { createHermesProvider } from './hermes.js'
export { createOpenCodeProvider } from './opencode.js'
export { createPiProvider } from './pi.js'

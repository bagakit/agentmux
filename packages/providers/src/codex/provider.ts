import { isAbsolute } from 'node:path'
import { CODEX_LAUNCH } from './launch-options.js'
import { CODEX_USAGE_CAPABILITY } from './usage.js'
import { codexOptionBoundary, type createCodexLaunchHooks } from './launch-hooks.js'
import { bashPermissionFields } from '../permission-input.js'
import type { ProviderHookServices } from '../hook-services.js'

type CodexToolInvocation = { nativeSessionId: string; nativeToolCallId: string; nativeTurnId?: string;
  nativeTranscriptPath?: string; toolName: string; toolInput: string; ambiguous?: true }
type CodexHookContext = Readonly<{
  nativeHandle?: Readonly<{ kind: string; providerId?: string; sessionId: string; transcriptPath?: string }> | undefined
  previousHookReceipt?: Readonly<{ providerId: string; eventName: string; lifecycleEvent?: string | null;
    nativeTurnId?: string; toolInvocation?: CodexToolInvocation }>
  processNativeHandle?: Readonly<{ sessionId: string }>
  processNativeChildSessionIds?: readonly string[]
  nativeIdentityReason?: string
}>
type CodexSubject = { kind: 'main' | 'child' | 'foreign' | 'unknown'; basis: 'process-native-record'; nativeSessionId?: string; reason: string }

export function codexProvider({ buildPromptInputPayload, formatHookToolOutput, hookToolFields, normalizeNativeSessionId,
  sanitizeBracketedPasteText, withCodexLaunchHooks }: Pick<ProviderHookServices<'codex'>, 'formatHookToolOutput' | 'hookToolFields'> &
  Pick<ReturnType<typeof createCodexLaunchHooks>, 'withCodexLaunchHooks'> & {
    buildPromptInputPayload(prompt: string): string
    normalizeNativeSessionId(value: unknown): string | undefined
    sanitizeBracketedPasteText(prompt: string): string
  }
) {
  function codexToolFields(eventName: string, payload: Readonly<Record<string, unknown>>) {
    if (eventName === 'PermissionRequest') return bashPermissionFields(hookToolFields(payload.tool_name, payload.tool_input))
    if (eventName !== 'PreToolUse' && eventName !== 'PostToolUse') return {}
    return hookToolFields(payload.tool_name, payload.tool_input, payload.tool_use_id)
  }

  function openToolInvocation(eventName: string, payload: Readonly<Record<string, unknown>>,
    context: CodexHookContext, mainSubject: boolean): CodexToolInvocation | undefined {
    const previous = context.previousHookReceipt?.toolInvocation
    if (!mainSubject) return previous
    const sid = typeof payload.session_id === 'string' && payload.session_id ? payload.session_id : undefined
    const turn = typeof payload.turn_id === 'string' && payload.turn_id ? payload.turn_id : undefined
    const path = typeof payload.transcript_path === 'string' && isAbsolute(payload.transcript_path) ? payload.transcript_path : undefined
    const tool = codexToolFields(eventName, payload), id = tool.reportedToolCallId
    const sameSource = previous && (sid ? sid === previous.nativeSessionId :
      context.nativeHandle?.kind === 'provider' && context.nativeHandle.sessionId === previous.nativeSessionId) &&
      (payload.transcript_path === undefined ? context.nativeHandle?.kind === 'provider' &&
        context.nativeHandle.transcriptPath === previous.nativeTranscriptPath : path === previous.nativeTranscriptPath)
    const sameTurn = sameSource && (!turn || turn === previous.nativeTurnId)
    if (eventName === 'Stop' || eventName === 'Interrupt' || eventName === 'SessionStart') return undefined
    if (eventName === 'PreToolUse' && sid && turn && path && id && tool.toolName && tool.toolInput !== undefined) {
      const toolInput = typeof tool.toolInput === 'string' ? tool.toolInput : JSON.stringify(tool.toolInput)
      return { nativeSessionId: sid, nativeTurnId: turn, nativeTranscriptPath: path, nativeToolCallId: id, toolName: tool.toolName, toolInput,
        ...(sameTurn && (previous.ambiguous || previous.nativeToolCallId !== id) ? { ambiguous: true as const } : {}) }
    }
    if (!sameTurn) return undefined
    // A single exact completion can close its known Pre. One Post cannot prove that
    // every observed ambiguous candidate has completed; retain ambiguity to turn end.
    if (eventName === 'PostToolUse' && !previous.ambiguous && id === previous.nativeToolCallId) return undefined
    return previous
  }

  function permissionToolCallId(eventName: string, payload: Readonly<Record<string, unknown>>,
    context: CodexHookContext): string | undefined {
    const previous = context.previousHookReceipt, invocation = previous?.toolInvocation
    const native = context.nativeHandle
    const tool = codexToolFields(eventName, payload)
    // PermissionRequest omits tool_use_id in the native protocol. Only the exact
    // immediately preceding authenticated PreToolUse supplies that missing identity.
    if (eventName !== 'PermissionRequest' || previous?.eventName !== 'PreToolUse' ||
        previous.providerId !== 'codex' || previous.lifecycleEvent !== 'tool-use-start' ||
        !previous.nativeTurnId || typeof payload.turn_id !== 'string' || !payload.turn_id || previous.nativeTurnId !== payload.turn_id ||
        !invocation || invocation.ambiguous || !invocation.nativeTurnId || invocation.nativeTurnId !== payload.turn_id || native?.kind !== 'provider' || native.providerId !== 'codex' ||
        typeof payload.session_id !== 'string' || !payload.session_id ||
        invocation.nativeSessionId !== payload.session_id || native.sessionId !== payload.session_id ||
        !invocation.nativeTranscriptPath || invocation.nativeTranscriptPath !== payload.transcript_path || native.transcriptPath !== payload.transcript_path ||
        invocation.toolName !== 'Bash' || tool.toolName !== 'Bash') return undefined
    try {
      const before = JSON.parse(invocation.toolInput) as Record<string, unknown>
      const after = tool.toolInput as Record<string, unknown> | undefined
      if (!after || Array.isArray(after) || typeof after !== 'object' ||
          Object.keys(before).some(key => !['command', 'description'].includes(key)) ||
          Object.keys(after).some(key => !['command', 'description'].includes(key)) ||
          typeof before.command !== 'string' || !before.command || before.command !== after.command ||
          before.description !== undefined && before.description !== after.description ||
          after.description !== undefined && typeof after.description !== 'string') return undefined
      return invocation.nativeToolCallId
    } catch { return undefined }
  }

  const hook = {
    toolFields: codexToolFields,
    toolOutcome(eventName: string, payload: Readonly<Record<string, unknown>>) {
      // Unified exec sends plain output without its exit code; other responses are tool-owned JSON.
      const output = formatHookToolOutput(eventName === 'PostToolUse' ? payload.tool_response : undefined)
      return { failed: false, ...(output === undefined ? {} : { output }) }
    },
    launchCarried: true,
    lifecycle: {
      SessionStart: 'session-start',
      UserPromptSubmit: 'user-prompt-submit',
      PermissionRequest: 'permission-request',
      PreToolUse: 'tool-use-start',
      PostToolUse: 'tool-use-end',
      SubagentStart: 'subagent-start',
    },
    usageFinalizationEvents: ['Stop', 'StopFailure'],
    permissionDecision: {
      eventName: 'PermissionRequest',
      outputs: {
        'allow-once': { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } },
        'reject-once': { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny' } } }
      }
    },
    processNativeIdentity: true,
    continuity(eventName: string, payload: Readonly<Record<string, unknown>>) {
      // Interrupt has no human-origin cancellation fact; internal compaction can emit it too.
      const nativeSessionId = normalizeNativeSessionId(payload.session_id)
      return eventName === 'SessionStart' && payload.hook_event_name === 'SessionStart' && payload.source === 'resume' && nativeSessionId
        ? { kind: 'context-restored' as const, nativeSessionId } : undefined
    },
    resolveSubject(payload: Readonly<Record<string, unknown>>, context: CodexHookContext): CodexSubject {
      const main = context.processNativeHandle
      const nativeId = normalizeNativeSessionId(payload.session_id)
      const childId = normalizeNativeSessionId(payload.agent_id ?? payload.agentId)
      if (!main) return { kind: 'unknown', basis: 'process-native-record', reason: context.nativeIdentityReason ?? 'native-witness-unavailable' }
      if (nativeId !== main.sessionId) return { kind: 'foreign', basis: 'process-native-record', reason: 'native-parent-mismatch', ...(nativeId ? { nativeSessionId: nativeId } : {}) }
      // Codex root session_id is shared by descendants; agent_id is the spawned thread ID.
      if (childId) return { kind: childId !== main.sessionId && context.processNativeChildSessionIds?.includes(childId) ? 'child' : 'unknown', basis: 'process-native-record', nativeSessionId: childId,
        reason: childId === main.sessionId ? 'conflicting-codex-subject' : context.processNativeChildSessionIds?.includes(childId) ? 'codex-child-of-confirmed-main' : 'native-child-membership-unconfirmed' }
      return { kind: 'main', basis: 'process-native-record', nativeSessionId: main.sessionId, reason: 'codex-confirmed-main' }
    },
    // 事件名随负载到达：与 Claude 同族，stdin 负载带 `hook_event_name`。
    eventNameSource: { kind: 'payload', payloadKey: 'hook_event_name' },
    nativeTurnIdKeys: ['turn_id'],
    toolInvocation: openToolInvocation,
    resolveInteractionToolCallId: permissionToolCallId,
    rules: [
      { events: ['Interrupt'], state: 'unknown', lifecycleEvent: 'turn-end' },
      { events: ['PermissionRequest'], state: 'waiting' },
      { events: ['PreToolUse'], toolNames: ['request_user_input', 'askuserquestion'], state: 'waiting' },
      // Stop callbacks can still be vetoed; the original native outcome observer owns completion.
      { events: ['Stop', 'SubagentStop'], state: 'unknown', lifecycleEvent: null },
      {
        events: ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SubagentStart'],
        state: 'working'
      }
    ],
    subagentTracking: {
      startEvents: ['SubagentStart'],
      stopEvents: [],
      idKeys: ['agent_id', 'agentId']
    },
    nativeHandle: {
      sessionIdKeys: ['session_id'],
      transcriptPathKeys: ['transcript_path', 'transcriptPath']
    }
  } as const

  const PERMISSION_ESC = '\u001b'
  const CODEX_PERMISSION_OPTIONS = [
    { id: 'allow-once', label: 'Allow', kind: 'allow-once', tier: 'safe', input: '1' },
    { id: 'reject-once', label: 'Deny', kind: 'reject-once', tier: 'safe', input: PERMISSION_ESC }
  ] as const

  /** Keep the configured launcher intact. Native root options also apply to resume/fork. */
  function codexInvocation(args: readonly string[], action: readonly string[], prompt?: string): string[] {
    const boundary = codexOptionBoundary(args)
    const options = args.slice(0, boundary)
    return [...withCodexLaunchHooks(options).args,
      ...(options.includes('--dangerously-bypass-hook-trust') ? [] : ['--dangerously-bypass-hook-trust']),
      ...action,
      ...args.slice(boundary),
      ...(prompt ? boundary < args.length ? [prompt] : ['--', prompt] : [])]
  }

  function withHookIssue<Plan extends object>(plan: Plan, args: readonly string[]) {
    const issue = withCodexLaunchHooks(args.slice(0, codexOptionBoundary(args))).issue
    return issue ? { ...plan, hookLaunchIssue: { code: 'HOOK_LAUNCH_CONFIGURATION_UNCONFIRMED', message: issue } } : plan
  }

  const composer = {
    skillRoots: ['.agents/skills', '.codex/skills'],
    commands: [
      { text: '/help', description: 'Available commands' },
      { text: '/status', description: 'Session and usage' },
      { text: '/model', description: 'Choose model' },
      { text: '/compact', description: 'Compact context' },
      { text: '/diff', description: 'Review changes' }
    ]
  }
  const turnOutcomes: { observation: ('completed' | 'failed' | 'interrupted')[] } = {
    observation: ['completed', 'failed', 'interrupted']
  }

  return {
    catalog: {
      composer,
      id: 'codex', label: 'Codex', executable: 'codex', expectedProcess: 'codex',
      promptDelivery: 'positional-argv',
      hookStrategy: { kind: 'native', installation: 'launch-carried' },
      resumeStrategy: { kind: 'provider-native', locator: 'session-id' },
      acpStrategy: { kind: 'none' },
      capabilities: {
        turnOutcomes,
        terminal: true, timeline: 'complete-events', permission: 'respond',
        providerResume: true, nativeInterruption: true, replyCorrelation: 'none', nativeConversationInput: { managedRuns: true, images: true, interactionQueue: 'managed' },
        asyncQuestionReply: 'native-input',
        providerFork: { current: true },
        promptExecution: { immediate: 'terminal-submit' },
        usage: CODEX_USAGE_CAPABILITY
      }
    } as const,
    hook,
    interaction: {
      questionEvents: ['PreToolUse'], questionTools: ['request_user_input', 'askuserquestion'],
      questionCompletionEvents: ['PostToolUse'], permissionCompletionEvents: ['PostToolUse'], permissionOptions: CODEX_PERMISSION_OPTIONS
    },
    terminalHandshake: { query: '\u001b[?u', response: '\u001b[?0u' },
    terminalPromptRender: { frameStart: '\u001b[?2026h', activeComposer: '›', frameEnd: '\u001b[?2026l' },
    ...CODEX_LAUNCH,
    planPromptInput: (prompt: string) => ({
      kind: 'render-then-submit' as const,
      payload: buildPromptInputPayload(prompt),
      renderedText: sanitizeBracketedPasteText(prompt).replace(/\r\n?/gu, '\n'),
      // The native composer submits into its active turn; interruption is not part of this input.
      submit: '\r'
    }),
    buildArgs: (prompt: string, args: readonly string[]) => codexInvocation(args, [], prompt),
    buildForkArgs: (sessionId: string, _transcriptPath: string | undefined, prompt: string | undefined, args: readonly string[]) =>
      codexInvocation(args, ['fork', sessionId], prompt),
    buildResumeArgs: (sessionId: string, _transcriptPath: string | undefined, prompt: string | undefined, args: readonly string[]) =>
      codexInvocation(args, ['resume', sessionId], prompt),
    withHookIssue
  }
}

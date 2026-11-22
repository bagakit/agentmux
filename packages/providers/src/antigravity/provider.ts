import { join } from 'node:path'
import { ANTIGRAVITY_LAUNCH_OPTIONS, ANTIGRAVITY_TERMINAL_IMMEDIATE, antigravitySettingsArgument } from './launch-options.js'
import { sameAntigravityTranscriptPair } from './transcript-source.js'

export function acceptsAntigravityV1VersionTwo(result: Readonly<Record<string, unknown>>): boolean {
  const identity = result.agentInfo
  return typeof identity === 'object' && identity !== null && 'name' in identity && identity.name === 'antigravity-acp' &&
    typeof result.agentCapabilities === 'object' && result.agentCapabilities !== null && !Array.isArray(result.agentCapabilities)
}

/** AGY reserves this native toolCallId namespace for choice interactions. */
export function isAntigravityQuestionToolCall(id: string): boolean {
  return id.startsWith('interaction_') && id.length > 'interaction_'.length
}

import type { ProviderHookServices } from '../hook-services.js'

const nativeJson = JSON as JSON & { rawJSON(source: string): unknown }

export const antigravityAcp = {
  protocolId: 'antigravity-acp.v1',
  launch(args: readonly string[], env: Record<string, string>) {
    return { args: ['acp', ...args], env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } }
  }
}

export const ANTIGRAVITY_HOOK_EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreInvocation', 'PostInvocation', 'PreToolUse', 'PostToolUse', 'Stop'
] as const

function nativeHook(services: ProviderHookServices<'antigravity'>) {
  const { formatHookToolOutput, hookToolFields } = services
  return {
    retainedRuntime: true,
    toolFields(eventName: string, payload: Readonly<Record<string, unknown>>) {
      if (eventName !== 'PreToolUse' && eventName !== 'PostToolUse') return {}
      const call = payload.toolCall
      if (!call || typeof call !== 'object' || Array.isArray(call)) return {}
      const toolCall = call as Record<string, unknown>
      return hookToolFields(toolCall.name, toolCall.args)
    },
    toolOutcome(eventName: string, payload: Readonly<Record<string, unknown>>) {
      const error = eventName === 'PostToolUse' && typeof payload.error === 'string' ? payload.error : undefined
      const failed = error !== undefined && error.trim().length > 0
      const output = formatHookToolOutput(error)
      // Native PostToolUse has an optional error string, but no successful output field.
      return { failed, ...(output === undefined ? {} : { output }) }
    },
    lifecycle: {
      SessionStart: 'session-start',
      UserPromptSubmit: 'user-prompt-submit',
      PreToolUse: 'tool-use-start',
      PostToolUse: 'tool-use-end',
    },
    // 事件名靠 `--event` 旗标送达（见下方 managedHookPlan 往 command 尾部追加 --event）。
    eventNameSource: { kind: 'flag' },
    rules: [
      { events: ['PreToolUse'], toolNames: ['ask_question', 'ask_permission', 'request_user_input', 'askuserquestion'], state: 'waiting' },
      // Stop runs before Hook decisions: decision=continue can re-enter the execution loop.
      // Neither terminationReason nor fullyIdle proves a final successful main turn.
      { events: ['Stop'], state: 'unknown', lifecycleEvent: null },
      // `UserPromptSubmit` 必须在这条 working 规则里，而它此前**漏了**——上面的安装清单
      // （ANTIGRAVITY_HOOK_EVENTS）装了它，rules 却没有任何一条提到它，于是它到达时 eventState 判
      // `unknown`。同族的 claude/codex/grok/gemini/cursor/copilot/kimi/droid 全都把它归 working，
      // 只有这里少一个（实测：它是全部 Provider 里唯一一个「装了的重开事件不在 rules 里」的）。
      //
      // 后果不止是少一个 working：turn-phase 闸门（hook-turn-phase.ts）按 Provider 的 rules 算「这家能不能
      // 重开一个 turn」，漏了它就等于对闸门声称 antigravity 无法重开，于是它退化成永不抑制，白丢一层
      // 「收尾后压制迟到工具事件」的保护。agent-provider-protocol.test.ts 里的结构不变量钉着这件事。
      { events: ['UserPromptSubmit', 'PreInvocation', 'PostInvocation', 'PreToolUse', 'PostToolUse', 'SessionStart'], state: 'working' }
    ],
    nativeHandle: {
      sessionIdKeys: ['conversationId', 'conversation_id', 'session_id', 'sessionId'],
      transcriptPathKeys: ['transcript_path', 'transcriptPath'],
      matchesTranscriptCompanion: sameAntigravityTranscriptPair
    }
  } as const
}

function managedHookPlan(services: ProviderHookServices<'antigravity'>, targetRoot: string) {
  const { runScopedHookCommand, hookCommandTimeout } = services
  const targetPath = targetRoot.endsWith('.json') ? targetRoot : join(targetRoot, '.gemini', 'config', 'hooks.json')
  const command = runScopedHookCommand('antigravity')
  const bundle: Record<string, unknown> = {}
  for (const eventName of ANTIGRAVITY_HOOK_EVENTS) {
    const eventCmd = `${command} --event ${eventName}`
    bundle[eventName] = eventName === 'PreToolUse' || eventName === 'PostToolUse'
      ? [{ matcher: '*', hooks: [{ type: 'command', command: eventCmd, ...hookCommandTimeout('antigravity') }] }]
      : [{ type: 'command', command: eventCmd, ...hookCommandTimeout('antigravity') }]
  }
  return {
    providerId: 'antigravity' as const,
    retainPreviousDeclarations: true as const,
    mutations: [{
      path: targetPath,
      content: `${JSON.stringify({ 'agentmux-status': bundle }, null, 2)}\n`,
      mode: 0o600,
      merge: { kind: 'json-managed-events' as const, key: 'agentmux-status' }
    }]
  }
}

export function antigravityProvider(services: ProviderHookServices<'antigravity'> & {
  AgentMuxError: new (message: string, code: string) => Error
  buildPromptInputPayload(prompt: string): string
}) {
  return {
    launchOptionsForReopen: (choices: { interaction?: string } | undefined) => choices?.interaction === ANTIGRAVITY_TERMINAL_IMMEDIATE.id
      ? { interaction: ANTIGRAVITY_TERMINAL_IMMEDIATE.id } : undefined,
    terminalSettingsArgs(args: readonly string[], interaction: string | undefined): string[] | undefined {
      if (interaction !== ANTIGRAVITY_TERMINAL_IMMEDIATE.id) return
      const settings = ANTIGRAVITY_TERMINAL_IMMEDIATE.settings
      const existing = antigravitySettingsArgument(args)
      if (!existing) return [`--settings=${JSON.stringify(settings)}`, ...args]
      if (existing.value?.trimStart().startsWith('{')) {
        let authored: Record<string, unknown> | undefined
        try {
          authored = JSON.parse(existing.value, (_key, item: unknown, context?: { source: string }) =>
            typeof item === 'number' ? nativeJson.rawJSON(context!.source) : item)
        }
        catch { /* AGY owns diagnostics for malformed authored settings. */ }
        if (authored) {
          if (authored.queuedMessages === settings.queuedMessages) return
          return [...args.slice(0, existing.offset), `--settings=${JSON.stringify({ ...authored, ...settings })}`,
            ...args.slice(existing.offset + existing.length)]
        }
      }
      throw new services.AgentMuxError(
        'Choose Terminal to use this Executor’s Antigravity --settings argument. To join the current turn, set queuedMessages to send-immediately in those settings.',
        'AGENT_LAUNCH_OPTION_CONFLICT')
    },
    planLocalHooks: (targetRoot: string) => managedHookPlan(services, targetRoot),
    catalog: {
      id: 'antigravity', label: 'Antigravity', executable: 'agy', expectedProcess: 'agy',
      promptDelivery: 'flag-prompt-interactive',
      hookStrategy: { kind: 'native', installation: 'explicit-managed' },
      resumeStrategy: { kind: 'provider-native', locator: 'session-id' },
      acpStrategy: { kind: 'adapter' },
      capabilities: {
        terminal: true, timeline: 'complete-events', permission: 'observe',
        providerResume: true, replyCorrelation: 'none'
      }
    } as const,
    buildArgs: (prompt: string, args: readonly string[]) => prompt ? ['--prompt-interactive', prompt, ...args] : [...args],
    planPromptInput: (prompt: string) => ({
      kind: 'single-phase' as const,
      data: `${services.buildPromptInputPayload(prompt.replace(/\r\n?/gu, '\n'))}\r`
    }),
    hook: nativeHook(services),
    launchOptions: ANTIGRAVITY_LAUNCH_OPTIONS,
    buildResumeArgs: (sessionId: string, _transcriptPath: string | undefined, prompt: string | undefined, args: readonly string[]) => [
      '--conversation', sessionId, ...args, ...(prompt ? ['--prompt-interactive', prompt] : [])
    ]
  }
}

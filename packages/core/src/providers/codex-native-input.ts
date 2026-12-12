import { nativeInputObservationUnavailable } from '../prompt-preparation.js'
import { mintObjectId } from '../object-id.js'
import { originalCodexListener, CODEX_NATIVE_TOKEN_ENV, CODEX_ACTOR_ID_ENV, CODEX_ACTOR_LIFECYCLE_ENV } from './codex-managed-frontend.js'
import { randomBytes } from 'node:crypto'
import { nativeInputSourceId } from '../native-input-correlation.js'
import { fileURLToPath } from 'node:url'
import { AgentMuxError } from '../errors.js'
import { runProcess } from '../process-runner.js'
import type { AgentProvider } from '../agent-provider.js'
import { CODEX_NATIVE_INPUT_PROTOCOL as PROTOCOL_ID, createCodexManagedLaunchSyntax, isCodexDirectInputThread,
  sendCodexNativeInput, type CodexManagedRunPlan } from '@agentmux/providers/codex/input-protocol'
import { connectCodexNativeActor } from '@agentmux/providers/codex/native-rpc'
import { prepareCodexDurableQueueInput } from './codex-native-queue.js'
import { isCodexManagedHookConfig } from './codex-hook-services.js'

const unavailableMessage = 'The exact native actor input service is unconfirmed. The original Agent and ordinary terminal input remain available.'
const unavailable = () => new AgentMuxError(unavailableMessage, 'AGENT_NATIVE_INPUT_UNAVAILABLE')
const listenerUnavailable = () => nativeInputObservationUnavailable(unavailableMessage, 'AGENT_NATIVE_INPUT_UNAVAILABLE', 'listener')

const { nativeServerConfig, nativeResumePlan } = createCodexManagedLaunchSyntax(isCodexManagedHookConfig)

const managedReleases = new Map<string, 'direct' | 'resume-only' | 'materialized-history'>([
  ['0.163.0', 'direct'],
  ['0.165.0', 'resume-only'],
  ['0.171.0', 'materialized-history'],
  ['0.172.0', 'materialized-history'],
  ['0.174.0', 'materialized-history'],
  ['0.177.1', 'materialized-history'],
  ['0.177.4', 'materialized-history'],
  ['0.179.0', 'materialized-history']
])
export const readCodexManagedLaunchRelease: NonNullable<AgentProvider['readManagedLaunchRelease']> = async (command, env, workspacePath) => {
  const version = await runProcess(command, ['--version'], { env, cwd: workspacePath, timeoutMs: 2_000, maxOutputBytes: 4096 }).catch(() => null)
  if (!version || version.exitCode !== 0 || version.stderr) return { state: 'unconfirmed', reason: 'probe-failed' }
  const release = /^codex-cli (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/u.exec(version.stdout.trim())?.[1]
  if (!release || release.length > 128) return { state: 'unconfirmed', reason: 'unrecognized-output' }
  return { state: managedReleases.has(release) ? 'supported' : 'unsupported', release }
}

export const prepareCodexManagedLaunch: NonNullable<AgentProvider['prepareManagedLaunch']> = async (plan, lifecycleOperationId, context) => {
  if (process.platform !== 'darwin' || context.kind === 'fork') return { plan }
  const prepared = context.kind === 'resume' ? nativeResumePlan(plan.args, context.prompt) : undefined
  if (context.kind === 'resume' && !prepared) return { plan }
  const carriesPrompt = Boolean(context.prompt?.trim() && plan.args.at(-2) === '--' && plan.args.at(-1) === context.prompt)
  const creation = context.kind === 'create' ? nativeServerConfig(carriesPrompt ? plan.args.slice(0, -2) : plan.args) : undefined
  if (!prepared && !creation) return { plan }
  const { serverConfig, frontendArgs } = (prepared ?? creation)!
  const managedLaunchRelease = await readCodexManagedLaunchRelease(plan.command, plan.env, context.workspacePath)
  if (managedLaunchRelease.state !== 'supported') return { plan, managedLaunchRelease }
  const launchMode = managedReleases.get(managedLaunchRelease.release)
  const requiresMaterializedHistory = launchMode === 'materialized-history'
  // The first admitted prompt materializes the rollout that these TUI releases join.
  if (context.kind === 'create' && (launchMode === 'resume-only' || requiresMaterializedHistory && !carriesPrompt)) return { plan, managedLaunchRelease }
  const nativeActor = { protocolId: PROTOCOL_ID, actorId: mintObjectId(), lifecycleOperationId, token: randomBytes(32).toString('hex'), frontendControl: true as const,
    initializationControl: true as const, listenerControl: true as const, configurationObservation: true as const, launch: { command: plan.command, args: [...plan.args] } }
  const managed: CodexManagedRunPlan = { command: plan.command, serverConfig, frontendArgs,
    ...(prepared ? { resume: prepared.resume } : { create: creation!.configuration,
      // The CLI's remote frontend and AgentMux's original history reader both
      // consume the same materialized rollout.
      ...(requiresMaterializedHistory ? { historyMode: 'legacy' as const } : {}) }) }
  return { nativeActor, managedLaunchRelease, promptDelivery: 'post-launch', plan: { ...plan, command: process.execPath,
    args: [fileURLToPath(new URL('./codex-managed-run.js', import.meta.url)), JSON.stringify(managed)],
    env: { ...plan.env, ELECTRON_RUN_AS_NODE: '1', [CODEX_NATIVE_TOKEN_ENV]: nativeActor.token, [CODEX_ACTOR_ID_ENV]: nativeActor.actorId, [CODEX_ACTOR_LIFECYCLE_ENV]: lifecycleOperationId } } }
}

export const prepareCodexNativeInput: NonNullable<AgentProvider['prepareNativeInput']> = async (context, target) => {
  if (!context.nativeActor) return await prepareCodexDurableQueueInput(context, target.allowIdleQueue ? { ...target, idleOnly: true } : target)
  if (target.providerId !== 'codex' || context.nativeActor.protocolId !== PROTOCOL_ID || target.idleOnly && target.expectedTurnId !== undefined) throw unavailable()
  const { processId, nativeActor, signal } = context
  const listener = await originalCodexListener({ processId, nativeActor, signal }, listenerUnavailable)
  // Discovery and the read-only RPC share one observation. Core alone knows
  // whether a dispatch claim already exists. Never wrap the input mutation.
  let disconnected = false
  const observe = async <T>(read: () => Promise<T>): Promise<T> => {
    try { return await read() }
    catch (error) {
      signal.throwIfAborted()
      if (disconnected) throw listenerUnavailable()
      throw error
    }
  }
  const { request: call, dispose } = await observe(() => connectCodexNativeActor(listener.endpoint, nativeActor.token,
    signal, 'agentmux_native_input', { onUnavailable: () => { disconnected = true } }))
  try {
    const assertPresent = async (): Promise<void> => {
      const value = await observe(() => call('thread/read', { threadId: target.nativeSessionId, includeTurns: false }))
      // read also serves unloaded history. Only the actor's live status proves membership.
      if (!isCodexDirectInputThread(value, target.nativeSessionId)) throw unavailable()
    }
    await assertPresent()
    const plan = { kind: 'native-rpc' as const, protocolId: PROTOCOL_ID, sourceId: nativeInputSourceId(target),
      actorId: nativeActor.actorId, threadId: target.nativeSessionId,
      ...(target.idleOnly ? { operation: 'queue-idle' as const } : target.expectedTurnId === undefined ? { operation: 'start-or-steer' as const } : { operation: 'steer' as const, expectedTurnId: target.expectedTurnId }) }
    const assertCurrent = async (): Promise<void> => {
      signal.throwIfAborted()
      await listener.assertCurrent()
      await assertPresent()
    }
    return { plan, assertCurrent, dispose, images: true,
      async send(prompt, frozen, images) {
        signal.throwIfAborted()
        if (frozen.protocolId !== plan.protocolId || frozen.actorId !== plan.actorId || frozen.sourceId !== plan.sourceId ||
            frozen.threadId !== plan.threadId || frozen.operation !== plan.operation || frozen.expectedTurnId !== target.expectedTurnId || !frozen.clientCorrelation) throw unavailable()
        await assertCurrent()
        return await sendCodexNativeInput(call, unavailable, prompt, frozen, images)
      } }
  } catch (error) { dispose(); throw error }
}

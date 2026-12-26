import { nativeInputObservationUnavailable } from '../prompt-preparation.js'
import { mintObjectId } from '../object-id.js'
import { originalCodexListener, CODEX_NATIVE_TOKEN_ENV, CODEX_ACTOR_ID_ENV, CODEX_ACTOR_LIFECYCLE_ENV } from './codex-managed-frontend.js'
import { randomBytes } from 'node:crypto'
import { nativeInputSourceId } from '../native-input-correlation.js'
import { fileURLToPath } from 'node:url'
import { AgentMuxError } from '../errors.js'
import { observeCodexLaunch } from './codex-managed-capabilities.js'
import type { AgentProvider } from '../agent-provider.js'
import { CODEX_NATIVE_INPUT_PROTOCOL as PROTOCOL_ID, createCodexManagedLaunchSyntax, isCodexDirectInputThread,
  sendCodexNativeInput, type CodexManagedRunPlan } from '@agentmux/providers/codex/input-protocol'
import { connectCodexNativeActor } from '@agentmux/providers/codex/native-rpc'
import { prepareCodexDurableQueueInput } from './codex-native-queue.js'
import { isCodexManagedHookConfig } from './codex-hook-services.js'

export { readCodexManagedLaunchRelease } from './codex-managed-capabilities.js'

const unavailableMessage = 'The exact native actor input service is unconfirmed. The original Agent and ordinary terminal input remain available.'
const unavailable = () => new AgentMuxError(unavailableMessage, 'AGENT_NATIVE_INPUT_UNAVAILABLE')
const listenerUnavailable = () => nativeInputObservationUnavailable(unavailableMessage, 'AGENT_NATIVE_INPUT_UNAVAILABLE', 'listener')

const { nativeServerConfig, nativeResumePlan } = createCodexManagedLaunchSyntax(isCodexManagedHookConfig)

export const prepareCodexManagedLaunch: NonNullable<AgentProvider['prepareManagedLaunch']> = async (plan, lifecycleOperationId, context) => {
  if (process.platform !== 'darwin' || context.kind === 'fork') return { plan }
  const prepared = context.kind === 'resume' ? nativeResumePlan(plan.args, context.prompt) : undefined
  if (context.kind === 'resume' && !prepared) return { plan }
  const carriesPrompt = Boolean(context.prompt?.trim() && plan.args.at(-2) === '--' && plan.args.at(-1) === context.prompt)
  // Without a first prompt there is no rollout for the terminal to join.
  if (context.kind === 'create' && !carriesPrompt) return { plan }
  const creation = context.kind === 'create' ? nativeServerConfig(plan.args.slice(0, -2)) : undefined
  if (!prepared && !creation) return { plan }
  const { serverConfig, frontendArgs } = (prepared ?? creation)!
  const managed: CodexManagedRunPlan = { command: plan.command, serverConfig, frontendArgs,
    ...(prepared ? { resume: prepared.resume } : { create: creation!.configuration,
      // The CLI's remote frontend and AgentMux's original history reader both
      // consume the same materialized rollout.
      historyMode: 'legacy' as const }) }
  const { release: managedLaunchRelease, capabilities } = await observeCodexLaunch(plan.command, plan.env, context.workspacePath, managed)
  if (!capabilities || !(prepared ? capabilities.resume : capabilities.create)) return { plan, managedLaunchRelease }
  if (!capabilities.steer) managed.steer = false
  if (capabilities.timing) managed.timing = true
  if (capabilities.optOutNotificationMethods) managed.optOutNotificationMethods = capabilities.optOutNotificationMethods
  const nativeActor = { protocolId: PROTOCOL_ID, actorId: mintObjectId(), lifecycleOperationId, token: randomBytes(32).toString('hex'), frontendControl: true as const,
    initializationControl: true as const, listenerControl: true as const, configurationObservation: true as const, launch: { command: plan.command, args: [...plan.args] } }
  return { nativeActor, managedLaunchRelease, promptDelivery: 'post-launch', plan: { ...plan, command: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('./codex-managed-run.js', import.meta.url)), JSON.stringify(managed)],
    env: { ...plan.env, ELECTRON_RUN_AS_NODE: '1', [CODEX_NATIVE_TOKEN_ENV]: nativeActor.token, [CODEX_ACTOR_ID_ENV]: nativeActor.actorId, [CODEX_ACTOR_LIFECYCLE_ENV]: lifecycleOperationId } } }
}

export const prepareCodexNativeInput: NonNullable<AgentProvider['prepareNativeInput']> = async (context, target) => {
  if (!context.nativeActor) return await prepareCodexDurableQueueInput(context, target.allowIdleQueue ? { ...target, idleOnly: true } : target)
  if (target.providerId !== 'codex' || context.nativeActor.protocolId !== PROTOCOL_ID || target.idleOnly && target.expectedTurnId !== undefined) throw unavailable()
  const { processId, nativeActor, signal } = context
  const listener = await originalCodexListener({ processId, nativeActor, signal }, listenerUnavailable)
  if (target.expectedTurnId !== undefined && listener.steer === false) throw unavailable()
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
      ...(target.idleOnly ? { operation: 'queue-idle' as const } : target.expectedTurnId === undefined
        ? { operation: 'start-or-steer' as const, interactionQueue: true as const }
        : { operation: 'steer' as const, expectedTurnId: target.expectedTurnId }) }
    const assertCurrent = async (): Promise<void> => {
      signal.throwIfAborted()
      // The original authenticated socket stays bound. Read its loaded-thread
      // fact alongside the kernel listener proof. Neither alone permits a send.
      await Promise.all([listener.assertCurrent(), assertPresent()])
      signal.throwIfAborted()
    }
    return { plan, assertCurrent, dispose, images: true,
      async send(prompt, frozen, images) {
        signal.throwIfAborted()
        if (frozen.protocolId !== plan.protocolId || frozen.actorId !== plan.actorId || frozen.sourceId !== plan.sourceId ||
            frozen.threadId !== plan.threadId || frozen.operation !== plan.operation || frozen.expectedTurnId !== target.expectedTurnId || !frozen.clientCorrelation) throw unavailable()
        const start = performance.now()
        let checked: number | undefined
        try {
          await assertCurrent()
          checked = performance.now()
          return await sendCodexNativeInput(call, unavailable, prompt, frozen, images)
        } finally {
          const end = performance.now()
          context.onDispatchTiming?.((checked ?? end) - start, checked === undefined ? undefined : end - checked)
        }
      } }
  } catch (error) { dispose(); throw error }
}

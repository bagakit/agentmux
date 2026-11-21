import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseAgentConfigurationSnapshot } from '../agent-configuration.js'
import type { AgentProviderDefinition, AgentProviderManagedStructured } from '../agent-provider.js'
import { normalizeNativeSessionId, normalizeNativeTranscriptPath } from '../agent-native-locator.js'
import { AgentMuxError } from '../errors.js'
import { mintObjectId } from '../object-id.js'
import type { AgentMuxAcpEvent, AgentPrivateNativeActor } from '../types.js'
import { buildPiRpcLaunchArgs, PI_RPC_PROTOCOL } from '@agentmux/providers/pi/launch-options'
import { matchesPiSessionFile, piRecord } from '@agentmux/providers/pi/rpc'
import type { PiRpcActorPlan } from '@agentmux/providers/pi/rpc-actor'
import { PI_RPC_ACTOR_ID, PI_RPC_ACTOR_LIFECYCLE, PI_RPC_ACTOR_TOKEN, piRpcUnavailable, piRpcWire } from './pi-rpc-owner.js'

const selects: AgentProviderManagedStructured['selects'] = choices => choices?.interaction === 'rpc'
const notApplied = { disposition: 'not_applied', confirmedInputBytes: 0 } as const

function originalActor({ nativeActor, processId, signal }: { nativeActor: AgentPrivateNativeActor; processId: number; signal: AbortSignal }) {
  const { protocolId, token, actorId, lifecycleOperationId } = nativeActor
  if (protocolId !== PI_RPC_PROTOCOL) throw piRpcUnavailable()
  const identity = { actorId, lifecycleOperationId, processId }
  return { identity, token,
    async read() {
      const snapshot = await piRpcWire.call(identity, token, { method: 'session.inspect' }, signal)
      const sessionId = normalizeNativeSessionId(snapshot.sessionId)
      const transcriptPath = normalizeNativeTranscriptPath(snapshot.transcriptPath)
      if (snapshot.state !== 'ready' || !sessionId || sessionId !== snapshot.sessionId ||
          snapshot.transcriptPath !== undefined && transcriptPath !== snapshot.transcriptPath || typeof snapshot.busy !== 'boolean' ||
          typeof snapshot.promptImages !== 'boolean' || snapshot.activePromptId !== undefined && typeof snapshot.activePromptId !== 'string') throw piRpcUnavailable()
      return { sessionId, transcriptPath, busy: snapshot.busy, activePromptId: snapshot.activePromptId, promptImages: snapshot.promptImages }
    }
  }
}

const managedPi: AgentProviderManagedStructured = {
  protocolId: PI_RPC_PROTOCOL,
  source: 'native-rpc',
  selects,
  async attach(context) {
    const actor = originalActor(context)
    const { identity, token } = actor
    const { signal, waitForReady } = context
    let snapshot
    for (;;) {
      try { snapshot = await actor.read(); break }
      catch (error) {
        if (signal.aborted || !waitForReady) throw error
        await wait(100, undefined, { signal })
      }
    }
    const { sessionId, transcriptPath } = snapshot
    let close: (() => void) | undefined
    return { adapterId: 'pi', sessionId, nativeProtocolId: PI_RPC_PROTOCOL,
      ...(transcriptPath ? { nativeTranscriptPath: transcriptPath } : {}),
      onEvent(listener, onError) {
        let stopped = false
        let delay = 100
        let timer: ReturnType<typeof setTimeout> | undefined
        let disconnect: (() => void) | undefined
        const subscribe = () => {
          if (stopped) return
          disconnect = piRpcWire.connect(identity, token, { method: 'session.watch', sessionId }, true, result => {
            const record = piRecord(result.record)
            if (result.state !== 'observation' || !piRecord(record?.event) || typeof record?.observedAt !== 'number') throw piRpcUnavailable()
            delay = 100
            listener(record.event as AgentMuxAcpEvent, record.observedAt)
          }, error => {
            if (stopped) return
            if (delay === 100) onError?.(error)
            timer = setTimeout(subscribe, delay)
            delay = Math.min(delay * 2, 2_000)
          })
        }
        close = () => { stopped = true; clearTimeout(timer); disconnect?.() }
        subscribe()
        return close
      },
      async respondPermission() { throw new AgentMuxError('This Pi RPC actor reports extension questions.', 'UNKNOWN_AGENT_INTERACTION') },
      async respondQuestion(requestId, decision, responseSignal) {
        const result = await piRpcWire.call(identity, token, { method: 'question.respond', sessionId, requestId, decision }, responseSignal)
        if (result.state !== 'question-written' || result.requestId !== requestId) throw new AgentMuxError(
          'The exact Pi extension question could not accept this response. Inspect the original interaction.', 'UNKNOWN_AGENT_INTERACTION', undefined,
          result.state === 'not-applied' ? notApplied : undefined)
      },
      async close() { close?.() }
    }
  },
  async prepareInput(context, plan, { hasImages }) {
    const actor = originalActor(context)
    const assertCurrent = async () => {
      const snapshot = await actor.read().catch(error => {
        context.signal.throwIfAborted()
        throw new AgentMuxError('The original Pi RPC endpoint did not confirm the input target.', 'AGENT_NATIVE_INPUT_UNAVAILABLE',
          error instanceof AgentMuxError ? error.code : undefined, notApplied)
      })
      if (snapshot.sessionId !== plan.threadId) throw new AgentMuxError('The original Pi RPC input belongs to another conversation.',
        'AGENT_NATIVE_INPUT_UNAVAILABLE', undefined, notApplied)
      if (snapshot.busy) throw new AgentMuxError('The original Pi RPC prompt is still active.', 'AGENT_PI_RPC_PROMPT_BUSY', undefined, notApplied)
      if (hasImages && !snapshot.promptImages) throw new AgentMuxError('The original Pi model has no confirmed image input.',
        'AGENT_PI_RPC_IMAGE_UNCONFIRMED', undefined, notApplied)
    }
    return { plan, assertCurrent, dispose() {},
      async send(prompt, { clientCorrelation, ...frozen }, images) {
        if (JSON.stringify(frozen) !== JSON.stringify(plan) || !clientCorrelation) throw new AgentMuxError(
          'The prepared Pi RPC input does not match the original claim.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
        const requestId = `pi-prompt-${createHash('sha256').update(clientCorrelation).digest('hex')}`
        const result = await piRpcWire.call(actor.identity, actor.token, { method: 'prompt.start', sessionId: plan.threadId, requestId,
          prompt, ...(images ? { images } : {}) }, context.signal)
        if (result.state === 'accepted' && result.requestId === requestId) return { outcome: 'admitted', requestId }
        if (result.state === 'busy' || result.state === 'not-applied') return { outcome: 'not-applied', errorCode: result.state === 'busy' ? -32003 : -32602 }
        throw piRpcUnavailable()
      }
    }
  },
  async interrupt(context, sessionId, expectedRequestId) {
    const actor = originalActor(context)
    const snapshot = await actor.read()
    if (snapshot.sessionId !== sessionId) throw piRpcUnavailable()
    const requestId = expectedRequestId ?? snapshot.activePromptId
    if (!requestId) throw new AgentMuxError('The original Pi RPC session has no confirmed active prompt.', 'AGENT_PI_RPC_TURN_NOT_ACTIVE', undefined, notApplied)
    const result = await piRpcWire.call(actor.identity, actor.token, { method: 'prompt.cancel', sessionId, requestId }, context.signal)
    if (result.state !== 'cancelled' || result.requestId !== requestId) throw new AgentMuxError('The original Pi prompt has no confirmed cancellation.',
      'AGENT_PI_RPC_CANCEL_UNCONFIRMED')
  }
}

export const piRpcContribution = {
  managedStructured: managedPi,
  async readConfiguration({ nativeActor, processId, signal }, sessionId) {
    if (nativeActor?.protocolId !== PI_RPC_PROTOCOL) return null
    const actor = originalActor({ nativeActor, processId, signal })
    const result = await piRpcWire.call(actor.identity, actor.token, { method: 'configuration.inspect', sessionId }, signal)
    if (result.state !== 'configuration') throw piRpcUnavailable()
    return result.snapshot === null ? null : parseAgentConfigurationSnapshot(result.snapshot)
  },
  async setConfiguration({ nativeActor, processId, signal }, sessionId, request) {
    if (nativeActor?.protocolId !== PI_RPC_PROTOCOL) throw new AgentMuxError('The original Pi RPC configuration endpoint is unavailable.', 'AGENT_CONFIGURATION_UNAVAILABLE')
    const actor = originalActor({ nativeActor, processId, signal })
    const result = await piRpcWire.call(actor.identity, actor.token, { method: 'configuration.set', sessionId,
      requestId: request.requestId, configId: request.configId, value: request.value, expectedRevision: request.expectedRevision }, signal)
    if (result.state === 'not-applied') throw new AgentMuxError('The original Pi configuration revision or choice changed.', 'AGENT_CONFIGURATION_CHANGED', undefined, notApplied)
    if (result.state !== 'configuration' || result.requestId !== request.requestId) throw piRpcUnavailable()
    return parseAgentConfigurationSnapshot(result.snapshot)
  },
  async prepareManagedLaunch(plan, lifecycleOperationId, context) {
    const rpc = selects(context.launchOptions)
    const original = context.originalResume?.nativeHandle
    if (context.kind === 'resume' && rpc !== selects(context.originalResume?.launchOptions)) throw new AgentMuxError(
      'The original Pi Session must keep its saved Terminal or RPC execution choice.', 'AGENT_PI_RPC_RESUME_SOURCE_UNCONFIRMED')
    if (!rpc) return { plan }
    if (context.kind === 'fork') throw new AgentMuxError('The original Pi RPC conversation has no confirmed fork capability.', 'AGENT_FORK_UNSUPPORTED')
    let resume: PiRpcActorPlan['resume']
    if (context.kind === 'resume') {
      if (original?.kind !== 'provider' || original.providerId !== 'pi' || !original.transcriptPath) throw new AgentMuxError(
        'Pi RPC resume needs the original persisted session file.', 'AGENT_PI_RPC_RESUME_SOURCE_UNCONFIRMED')
      resume = { sessionId: original.sessionId, sessionFile: original.transcriptPath }
      if (!await matchesPiSessionFile(resume, context.workspacePath)) throw new AgentMuxError(
        'The original Pi session header is unconfirmed for this execution directory. Restore its original file before resuming.', 'AGENT_PI_RPC_RESUME_SOURCE_UNCONFIRMED')
    }
    const args = buildPiRpcLaunchArgs(context.invocationArgs, resume?.sessionFile)
    const nativeActor = { protocolId: PI_RPC_PROTOCOL, actorId: mintObjectId(), lifecycleOperationId,
      token: randomBytes(32).toString('hex'), launch: { command: plan.command, args } }
    const originalPlan: PiRpcActorPlan = { ...nativeActor.launch, cwd: context.workspacePath, ...(resume ? { resume } : {}) }
    return { nativeActor, managedHooks: false, promptDelivery: 'post-launch', plan: { ...plan, command: process.execPath,
      args: [fileURLToPath(new URL('./pi-rpc-owner.js', import.meta.url)), JSON.stringify(originalPlan)],
      env: { ...plan.env, ELECTRON_RUN_AS_NODE: '1', [PI_RPC_ACTOR_TOKEN]: nativeActor.token, [PI_RPC_ACTOR_ID]: nativeActor.actorId,
        [PI_RPC_ACTOR_LIFECYCLE]: lifecycleOperationId } } }
  }
} satisfies Pick<AgentProviderDefinition, 'prepareManagedLaunch' | 'managedStructured' | 'readConfiguration' | 'setConfiguration'>

import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { createAcpProbe, type AcpLaunch, type AcpV1VersionTwo } from '@agentmux/providers/acp/acp-probe'
import { ACP_ACTOR_ID, ACP_ACTOR_LIFECYCLE, ACP_ACTOR_TOKEN } from '@agentmux/providers/acp/acp-actor'
import { acpActor, acpFraming } from './acp-owner.js'
import { AgentMuxError } from '../errors.js'
import { mintObjectId } from '../object-id.js'
import { acpPromptRequestId } from '../native-input-correlation.js'
import type { AgentProviderDefinition, AgentProviderManagedStructured } from '../agent-provider.js'

export function withManagedAcp(definition: AgentProviderDefinition, options: {
  protocolId: string
  launch: AcpLaunch
  selectsAcp: AgentProviderManagedStructured['selects']
  acceptsV1VersionTwo?: AcpV1VersionTwo
  supportsSteering?: true
  /** A Provider-owned entry receives the original configured arguments. */
  ownerEntry?: URL
}): AgentProviderDefinition {
  const { protocolId, launch, selectsAcp, ownerEntry } = options
  const { id: providerId } = definition.catalog
  return {
    ...definition,
    probeAcp: createAcpProbe(acpFraming, launch, options.acceptsV1VersionTwo),
    async prepareManagedLaunch(plan, lifecycleOperationId, context) {
      const original = context.originalResume
      const acp = selectsAcp(context.launchOptions)
      const originalAcp = selectsAcp(original?.launchOptions)
      if (context.kind === 'resume' && acp !== originalAcp) throw new AgentMuxError(
        'The structured and terminal launch choices belong to their original conversation. Keep this original Session and its execution choice.',
        'AGENT_ACP_RESUME_SOURCE_UNCONFIRMED')
      if (!acp) return { plan }
      if (context.kind === 'fork') throw new AgentMuxError('The original ACP conversation has no confirmed fork capability.', 'AGENT_FORK_UNSUPPORTED')
      const origin = original
      if (context.kind === 'resume' && (origin?.nativeHandle.kind !== 'provider' || origin.nativeHandle.providerId !== providerId)) throw new AgentMuxError(
        'This resume target has no confirmed original ACP execution context.', 'AGENT_ACP_RESUME_SOURCE_UNCONFIRMED')
      const actor = { protocolId, actorId: mintObjectId(), lifecycleOperationId,
        token: randomBytes(32).toString('hex'), launch: { command: plan.command, args: [...context.invocationArgs] } }
      const invocation = ownerEntry ? { args: actor.launch.args, env: plan.env } : launch(actor.launch.args, plan.env)
      const entry = fileURLToPath(ownerEntry ?? new URL('./acp-owner.js', import.meta.url))
      return { nativeActor: actor, managedHooks: false, promptDelivery: 'post-launch', plan: { ...plan, command: process.execPath,
        args: [entry, JSON.stringify({ command: actor.launch.command, args: invocation.args, cwd: context.workspacePath,
          ...(origin ? { resumeSessionId: origin.nativeHandle.sessionId } : {}) })],
        env: { ...invocation.env, ELECTRON_RUN_AS_NODE: '1', [ACP_ACTOR_TOKEN]: actor.token, [ACP_ACTOR_ID]: actor.actorId, [ACP_ACTOR_LIFECYCLE]: lifecycleOperationId } } }
    },
    async readConfiguration({ nativeActor, processId, signal }, nativeSessionId) {
      if (nativeActor?.protocolId !== protocolId) return null
      const { actorId, lifecycleOperationId, token } = nativeActor
      return await acpActor.readConfiguration({ actorId, lifecycleOperationId, processId }, token, nativeSessionId, signal)
    },
    async setConfiguration({ nativeActor, processId, signal }, nativeSessionId, request) {
      if (nativeActor?.protocolId !== protocolId) throw new AgentMuxError('The original native configuration actor is unavailable.', 'AGENT_CONFIGURATION_UNAVAILABLE')
      const { actorId, lifecycleOperationId, token } = nativeActor
      return await acpActor.setConfiguration({ actorId, lifecycleOperationId, processId }, token, nativeSessionId,
        { configId: request.configId, value: request.value, expectedRevision: request.expectedRevision, requestId: request.requestId }, signal)
    },
    managedStructured: {
      protocolId,
      source: 'acp',
      selects: selectsAcp,
      ...(options.supportsSteering ? { supportsSteering: true as const } : {}),
      async prepareInput({ nativeActor, processId, signal }, plan, { hasImages }) {
        const { actorId, lifecycleOperationId, token } = nativeActor
        const identity = { actorId, lifecycleOperationId, processId }
        const assertCurrent = async (): Promise<void> => {
          signal.throwIfAborted()
          const snapshot = await acpActor.inspect(identity, token, signal)
          if (snapshot.state !== 'ready' || snapshot.sessionId !== plan.threadId) throw new AgentMuxError(
            'The original native ACP session could not confirm its input endpoint.', 'AGENT_ACP_ACTOR_UNCONFIRMED')
          if (hasImages && !snapshot.promptImages) throw new AgentMuxError(
            'The original ACP agent did not advertise image input. The original input remains available.',
            'AGENT_ACP_PROMPT_CONTENT_UNSUPPORTED', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
          if (plan.operation === 'steer') {
            if (!options.supportsSteering || snapshot.activePromptId !== plan.expectedTurnId) throw new AgentMuxError(
              'The original ACP turn is no longer confirmed for this message.', 'AGENT_ACP_STEERING_TARGET_CHANGED')
          } else if (snapshot.activePromptId !== undefined) throw new AgentMuxError(
            'The current ACP turn is still active.', 'AGENT_ACP_PROMPT_BUSY')
        }
        return { plan, assertCurrent, dispose() {},
          async send(prompt, { clientCorrelation, ...frozen }, images) {
            if (!isDeepStrictEqual(frozen, plan) || !clientCorrelation) throw new AgentMuxError(
              'The prepared ACP request does not match the original input claim.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
            const requestId = acpPromptRequestId(clientCorrelation)
            if (plan.operation === 'steer') return await acpActor.steerPrompt(identity, token, {
              sessionId: plan.threadId, requestId, expectedTurnId: plan.expectedTurnId, prompt, ...(images ? { images } : {})
            }, signal)
            return await acpActor.submitPrompt(identity, token, { sessionId: plan.threadId, requestId, clientCorrelation, prompt, ...(images ? { images } : {}) }, signal)
          }
        }
      },
      async interrupt({ nativeActor, processId, signal }, nativeSessionId, expectedRequestId) {
        const { actorId, lifecycleOperationId, token } = nativeActor
        const identity = { actorId, lifecycleOperationId, processId }
        const snapshot = await acpActor.inspect(identity, token, signal)
        if (snapshot.state !== 'ready' || snapshot.sessionId !== nativeSessionId) throw new AgentMuxError(
          'The original ACP cancellation target could not be confirmed.', 'AGENT_ACP_CANCEL_UNCONFIRMED')
        const requestId = expectedRequestId ?? snapshot.activePromptId
        if (requestId === undefined) throw new AgentMuxError('The original ACP session has no active prompt.',
          'AGENT_ACP_TURN_NOT_ACTIVE', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
        return await acpActor.cancelPrompt(identity, token, { sessionId: nativeSessionId, requestId }, signal)
      },
      async attach({ nativeActor, processId, signal, waitForReady }) {
        const { actorId, lifecycleOperationId, token } = nativeActor
        const identity = { actorId, lifecycleOperationId, processId }
        const observe = () => acpActor.inspect(identity, token, signal)
        let snapshot
        for (;;) {
          try { snapshot = await observe() }
          catch (error) {
            if (!waitForReady || signal.aborted) throw error
            await wait(100, undefined, { signal })
            continue
          }
          if (snapshot.state !== 'initializing' || !waitForReady) break
          await wait(100, undefined, { signal })
        }
        if (snapshot.state !== 'ready') throw new AgentMuxError(snapshot.state === 'initializing' ? 'The original ACP initialization is still pending.' :
          snapshot.state === 'authentication-required' ? `${definition.catalog.label} requires authentication at ${snapshot.stage}.` : `The original ACP step ${snapshot.stage} is unconfirmed.`,
          snapshot.state === 'authentication-required' ? 'AGENT_ACP_AUTHENTICATION_REQUIRED' : 'AGENT_ACP_ACTOR_UNCONFIRMED')
        const sessionId = snapshot.sessionId
        let close: (() => void) | undefined
        return { adapterId: providerId, sessionId,
          ...(snapshot.transcriptPath === undefined ? {} : { nativeTranscriptPath: snapshot.transcriptPath }),
          onEvent(listener, onError) {
            listener({ type: 'native-session', sessionId })
            let disposed = false, timer: ReturnType<typeof setTimeout> | undefined, stop: (() => void) | undefined
            let delay = 100
            const start = () => {
              if (disposed) return
              stop = acpActor.observe(identity, token, sessionId, (event, observedAt) => {
                delay = 100
                listener(event, observedAt)
              }, error => {
                if (disposed) return
                if (delay === 100) onError?.(error)
                timer = setTimeout(start, delay)
                delay = Math.min(delay * 2, 2000)
              })
            }
            close = () => { disposed = true; clearTimeout(timer); stop?.() }
            start()
            return close
          },
          async respondPermission(requestId, decision, responseSignal) {
            await acpActor.respondPermission(identity, token, sessionId, requestId, decision,
              AbortSignal.any([responseSignal, AbortSignal.timeout(5000)]))
          },
          async respondQuestion(requestId, decision, responseSignal) {
            await acpActor.respondQuestion(identity, token, sessionId, requestId, decision,
              AbortSignal.any([responseSignal, AbortSignal.timeout(5000)]))
          },
          async close() { close?.() }
        }
      }
    },
    async discoverNativeSession(context) {
      const nativeActor = context.nativeActor
      if (nativeActor?.protocolId !== protocolId) return definition.discoverNativeSession?.(context) ?? null
      const { actorId, lifecycleOperationId, token } = nativeActor
      const identity = { actorId, lifecycleOperationId, processId: context.processId }
      const inspect = () => acpActor.inspect(identity, token, context.signal)
      const original = await inspect()
      if (original.state !== 'ready') return null
      const { sessionId, transcriptPath } = original
      return { handle: { kind: 'provider', providerId, sessionId,
        ...(transcriptPath === undefined ? {} : { transcriptPath }) },
        async assertCurrent() {
          const current = await inspect()
          if (current.state !== 'ready' || current.sessionId !== sessionId || current.transcriptPath !== transcriptPath) throw new AgentMuxError(
            'The original ACP conversation source changed during observation. Its retained records and input remain available.',
            'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
        }
      }
    },
  }
}

import { fileURLToPath } from 'node:url'
import { createActorWire } from '@agentmux/providers/acp/actor-wire'
import { runPiRpcActor, type PiRpcActorPlan } from '@agentmux/providers/pi/rpc-actor'
import { normalizeNativeSessionId, normalizeNativeTranscriptPath } from '../agent-native-locator.js'
import { AgentMuxError } from '../errors.js'
import { observeRead } from '../observation-read.js'
import { AgentMuxRpcLines, rpcEncode } from '../public-rpc-frame.js'

export const PI_RPC_ACTOR_TOKEN = 'AGENTMUX_PI_RPC_ACTOR_TOKEN'
export const PI_RPC_ACTOR_ID = 'AGENTMUX_PI_RPC_ACTOR_ID'
export const PI_RPC_ACTOR_LIFECYCLE = 'AGENTMUX_PI_RPC_ACTOR_LIFECYCLE'

export const piRpcUnavailable = () => new AgentMuxError('The original Pi RPC actor could not confirm this operation. Refresh its Agent Session to recheck the endpoint.',
  'AGENT_PI_RPC_UNCONFIRMED')

export const piRpcWire = createActorWire({ AgentMuxRpcLines, rpcEncode, observeRead }, piRpcUnavailable)

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { [PI_RPC_ACTOR_TOKEN]: token, [PI_RPC_ACTOR_ID]: actorId, [PI_RPC_ACTOR_LIFECYCLE]: lifecycleOperationId,
      AGENTMUX_HOOK_TOKEN: _hookToken, AGENTMUX_HOOK_URL: _hookUrl, ...env } = process.env
    if (!token || !/^[a-f0-9]{64}$/u.test(token) || !actorId || !lifecycleOperationId) throw piRpcUnavailable()
    const plan = JSON.parse(process.argv[2]!) as PiRpcActorPlan
    process.exitCode = await runPiRpcActor(plan, { identity: { actorId, lifecycleOperationId, processId: process.pid }, token, env },
      { normalizeNativeSessionId, normalizeNativeTranscriptPath, AgentMuxError, AgentMuxRpcLines, rpcEncode, observeRead, wire: piRpcWire, piRpcUnavailable })
  } catch { process.exitCode = 1 }
}

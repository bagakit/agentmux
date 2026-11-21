import { fileURLToPath } from 'node:url'
import { createAcpActor, type AcpActorPlan } from '@agentmux/providers/acp/acp-actor'
import { AgentMuxError } from '../errors.js'
import { observeRead } from '../observation-read.js'
import { AgentMuxRpcLines, isRpcId, rpcEncode } from '../public-rpc-frame.js'

export const acpFraming = { observeRead, AgentMuxRpcLines, isRpcId, rpcEncode }
export const acpActor: ReturnType<typeof createAcpActor> = createAcpActor({ ...acpFraming, AgentMuxError })

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const plan = JSON.parse(process.argv[2]!) as AcpActorPlan
    process.exitCode = await acpActor.run(plan)
  } catch { process.exitCode = 1 }
}

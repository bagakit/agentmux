import { AgentMuxError } from '@agentmux/core'
import type { ConnectionServices } from '@agentmux/connectors'
import type { MoteContextOptions } from '../mote/index.js'

/** Consult the Agent connector only for the original membership and external audience check. */
export type AgentAudience = () => Promise<Pick<ConnectionServices, 'assertOwnAgent'> | undefined>

export function privateAgentCheck(read: AgentAudience): MoteContextOptions['assertPrivateAgent'] {
  return async (target, agent, assertCurrent) => {
    const services = await read()
    if (!services?.assertOwnAgent)
      throw new AgentMuxError('Private Mote membership cannot be verified on this Host.', 'CONTROL_UNAVAILABLE')
    await services.assertOwnAgent(target, { agentHostId: agent.hostId, actor: { kind: 'agent', id: agent.agentSessionId }, assertCurrent })
  }
}

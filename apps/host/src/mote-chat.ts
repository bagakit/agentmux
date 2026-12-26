import { AgentMuxError, executorLaunchConfiguration, type AgentMuxHeadlessRuntime, type AgentMuxSpatialStateStore } from '@agentmux/core'
import { createMoteChatAgents } from './mote-chat-agents.js'
import { createHostMoteMembership } from './mote-membership.js'
import { createMoteChatResources, readConfiguredExecutor, readMoteResourceConfiguration } from './mote-resources.js'

export function createHostMoteChatResources(configurationPath: string, spatial: AgentMuxSpatialStateStore) {
  return createMoteChatResources({
    configuration: resource => readMoteResourceConfiguration(configurationPath, resource),
    catalog: target => spatial.readSpaceZone(target.zoneId, target.spaceId)
  })
}

/** Read the saved Mote's original configuration; no configuration or environment goes on RPC. */
export function createHostMoteChat(options: {
  configurationPath: string
  spatial: AgentMuxSpatialStateStore
  runtime(): AgentMuxHeadlessRuntime
}) {
  const resources = createHostMoteChatResources(options.configurationPath, options.spatial)
  const exact = (hostId: string) => {
    if (hostId !== 'local') throw new AgentMuxError('The original Mote resource belongs to another Host. Its saved route and existing conversations are retained.', 'MOTE_CHAT_HOST_UNAVAILABLE')
    return options.runtime()
  }
  const agents = createMoteChatAgents({ resources,
    clients: () => [{ hostId: 'local', client: options.runtime().client }],
    executors: {
      resolve: async (hostId, executorId) => {
        exact(hostId)
        const config = await readConfiguredExecutor(options.configurationPath, executorId)
        return { providerId: config.providerId, launch: executorLaunchConfiguration(config) }
      },
      create: async prepared => {
        if (prepared.executorRevision !== undefined) throw new AgentMuxError('This original prepared creation belongs to another Executor owner. Retain its exact operation and inspect it without recomposing.', 'MOTE_CHAT_EXECUTOR_UNCONFIRMED')
        return await exact(prepared.executionHostId).client.createAgentWithDelivery(prepared.input)
      }
    }
  })
  return { agents, assertTarget: agents.assertTarget, assertReady: agents.assertReady, member: createHostMoteMembership(options.spatial) }
}

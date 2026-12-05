import type { AgentConfigurationSnapshot, AgentInformationSnapshot } from '@agentmux/core'
import { agentCurrentModel, agentModelOption } from '@agentmux/core/agent-information'

/** Both surfaces may describe an observation. Only Core's current value can select a choice. */
export function agentModelPresentation(information?: AgentInformationSnapshot, configuration?: AgentConfigurationSnapshot, turnModelId?: string) {
  const option = agentModelOption(configuration)
  const current = agentCurrentModel(information, configuration)
  if (current) return { option, current }

  if (option) {
    const name = option.choices.find(choice => choice.value === option.currentValue)?.name ?? option.currentValue
    return { option, previous: { id: option.currentValue, name, source: 'configuration' as const } }
  }
  if (turnModelId) return { previous: { id: turnModelId, name: turnModelId, source: 'turn' as const } }
  if (information?.model) {
    const { id, name } = information.model
    return { previous: { id, name: name ?? id, source: 'information' as const } }
  }
  return {}
}

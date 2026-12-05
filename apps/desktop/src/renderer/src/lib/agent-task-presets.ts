import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { type AgentTaskPresetId, type AgentDeriveTargetKind } from '@agentmux/core/agent-derived-actions'
import type { SemanticIconId } from '@agentmux/client-ui/icons'

const icons = {
  organize: 'object.list', analyze: 'action.inspect', learn: 'object.notebook'
} as const satisfies Record<AgentTaskPresetId, SemanticIconId>
export const agentTaskPresetIcon = (id: AgentTaskPresetId) => icons[id]

export function agentTaskPresetPrompt(kind: AgentTaskPresetId, recipient: AgentDeriveTargetKind): string {
  if (kind !== 'learn') return getAmuxProtocolTemplate('focus-task', kind)
  const perspective = getAmuxProtocolTemplate('focus-task', recipient === 'mote' ? 'mote-perspective' : 'project-perspective')
  return renderAmuxProtocol('focus-task', 'learn', { perspective })
}

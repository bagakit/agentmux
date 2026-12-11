import { AGENTMUX_AGENT_MESSAGING_ENTRY } from '@agentmux/core'
import { formatAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'

export function expectedProgressNote(loopId: string): string {
  const origin = renderAmuxProtocol('schedule-input', 'automation', { automation: loopId })
  return formatAmuxTriggerNote('automation', origin + '\n\n' + AGENTMUX_AGENT_MESSAGING_ENTRY)
}

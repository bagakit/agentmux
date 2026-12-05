import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import type { AgentDeriveTargetKind } from '@agentmux/core/agent-derived-actions'

export type AgentTaskPresetId = 'organize' | 'analyze' | 'learn'
export const AGENT_TASK_PRESETS = [
  { id: 'organize', label: '找出可合并或收尾的任务', description: '按跟进收益和清理风险，提出有依据的整理建议', icon: 'object.list' },
  { id: 'analyze', label: '分析问题原因，给出改进建议', description: '判断哪里值得介入，给出依据和最小改动', icon: 'action.inspect' },
  { id: 'learn', label: '把可复用的做法写成草稿', description: '提炼下次可用的判断方法和适用条件', icon: 'object.notebook' }
] as const satisfies readonly { id: AgentTaskPresetId; label: string; description: string; icon: string }[]

export function agentTaskPresetPrompt(kind: AgentTaskPresetId, recipient: AgentDeriveTargetKind): string {
  if (kind !== 'learn') return getAmuxProtocolTemplate('focus-task', kind)
  const perspective = getAmuxProtocolTemplate('focus-task', recipient === 'mote' ? 'mote-perspective' : 'project-perspective')
  return renderAmuxProtocol('focus-task', 'learn', { perspective })
}

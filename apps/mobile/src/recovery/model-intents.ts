import type { AgentConfigurationSet } from '@agentmux/core'
import { parseAgentConfigurationSet } from '@agentmux/core/agent-configuration'

/** runtimeId identifies the connected Host. The request also pins its original Native Runtime. */
export type MobileModelIntent = { runtimeId: string; request: AgentConfigurationSet }

export function parseMobileModelIntent(value: unknown): MobileModelIntent {
  const item = value as Partial<MobileModelIntent> | null
  if (item && Object.keys(item).length === 2 && typeof item.runtimeId === 'string' && item.runtimeId.trim()) {
    const request = parseAgentConfigurationSet(item.request)
    if (request.target.hostId === 'local' && typeof request.value === 'string') return { runtimeId: item.runtimeId, request }
  }
  throw new Error('无法读取原模型切换记录，已保留原数据。')
}

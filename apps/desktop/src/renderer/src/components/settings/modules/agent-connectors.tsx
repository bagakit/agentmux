import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { AgentConnectorsPane } from '../AgentConnectorsPane'
import type { SettingsModule } from '../settings-catalog'

export const agentConnectorsSettingsModule = {
  id: 'agent-connectors', group: 'connectors', connectorIdentity: 'agent', archetype: 'library',
  title: 'Agent Connectors', description: 'Manage the bots that connect Agents and Motes to conversations.',
  icon: semanticIconComponent('object.agent'),
  keywords: 'channel bot application agent 机器人连接器 机器人 应用 连接器',
  savedSummary: () => 'Saved bots and platform setup',
  Pane: AgentConnectorsPane
} as const satisfies SettingsModule

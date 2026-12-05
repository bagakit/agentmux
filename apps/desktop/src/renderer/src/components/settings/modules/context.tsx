import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { MoteSourcesPane } from '../context/ContextSettings'
import { HumanConnectorIcon, HumanLarkPane, HumanSlackPane } from '../context/HumanConnectors'
import { HumanSourcesPane } from '../context/HumanSourcesPane'
import type { SettingsModule } from '../settings-catalog'

export const humanLarkSettingsModule = {
  id: 'human-lark', group: 'connectors', connectorIdentity: 'human', archetype: 'console',
  title: 'Lark', description: 'Verify your Feishu account on the local Host.',
  icon: ({ size = 14 }) => <HumanConnectorIcon adapterId="feishu" size={size} />,
  keywords: 'human personal user account feishu token credentials 飞书 用户 个人 账号 验证 令牌 连接器',
  savedSummary: () => 'Personal Feishu account and token setup',
  Pane: HumanLarkPane
} as const satisfies SettingsModule

export const humanSlackSettingsModule = {
  id: 'human-slack', group: 'connectors', connectorIdentity: 'human', archetype: 'console',
  title: 'Slack', description: 'Verify your Slack workspace account on the local Host.',
  icon: ({ size = 14 }) => <HumanConnectorIcon adapterId="slack" size={size} />,
  keywords: 'human personal user account workspace token credentials 用户 工作区 个人 账号 验证 令牌 连接器',
  savedSummary: () => 'Personal Slack account and token setup',
  Pane: HumanSlackPane
} as const satisfies SettingsModule

export const contextSourcesSettingsModule = {
  id: 'context-sources', group: 'human-context', archetype: 'console',
  title: 'Sources', description: 'Manage your personal archive on this Host.',
  icon: semanticIconComponent('object.folder-link'),
  keywords: 'human sources context channels sync collection history 数据源 同步 采集 渠道',
  savedSummary: () => 'Personal chats, retention and saved history',
  Pane: HumanSourcesPane
} as const satisfies SettingsModule

export const contextAccessSettingsModule = {
  id: 'context-access', group: 'human-context', archetype: 'console',
  title: 'Access & Permissions', description: 'Manage what a Mote may read or send on your behalf.',
  icon: semanticIconComponent('object.connection-code'),
  keywords: 'human context permissions grant revoke access privacy share disclosure approvals 个人 授权 访问 撤销 披露 批准',
  savedSummary: () => 'Read access and one-time approvals',
  Pane: props => <MoteSourcesPane {...props} view="access" />
} as const satisfies SettingsModule

export const contextSubscriptionsSettingsModule = {
  id: 'context-subscriptions', group: 'mote-context', archetype: 'console',
  title: 'Subscriptions', description: 'See what this Mote can read and where it left off.',
  icon: semanticIconComponent('object.bookmark'),
  keywords: 'mote context subscriptions reviewed unread progress 伙伴 订阅 进度 已读',
  savedSummary: () => 'Subscribed chats and reading progress',
  Pane: props => <MoteSourcesPane {...props} view="subscriptions" />
} as const satisfies SettingsModule

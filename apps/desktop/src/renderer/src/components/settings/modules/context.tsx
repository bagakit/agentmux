import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { ContextSharingPane } from '../context/ContextSharingPane'
import { MoteSourcesPane } from '../context/ContextSettings'
import { HumanConnectorIcon } from '../context/HumanPlatforms'
import { HumanConnectorsPane, HumanLarkPane, HumanSlackPane } from '../context/HumanConnectors'
import { HumanSourcesPane } from '../context/HumanSourcesPane'
import type { SettingsModule } from '../settings-catalog'

export const humanConnectorsSettingsModule = {
  id: 'human-connectors', group: 'connectors', connectorIdentity: 'human', archetype: 'library',
  title: 'Human Connectors', description: 'Connect and verify your personal accounts.',
  icon: semanticIconComponent('object.human'),
  keywords: 'human personal user accounts connections credentials 用户 个人 账号 验证 令牌 连接器',
  savedSummary: () => 'Personal accounts on this Host',
  Pane: HumanConnectorsPane
} as const satisfies SettingsModule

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

export const contextSharingSettingsModule = {
  id: 'context-sharing', group: 'human-context', archetype: 'console',
  title: 'Sharing overview', description: 'Check which Motes receive each conversation and what can wake them.',
  icon: semanticIconComponent('object.human-context'),
  keywords: 'human context sharing overview sources subscriptions pause receive hooks retention revoke 共享 总览 来源 订阅 暂停 唤醒 留存 撤销',
  savedSummary: () => 'Grants, receiving, wake rules and recent runs',
  Pane: ContextSharingPane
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
  title: 'Subscriptions', description: 'Manage receiving and see where this Mote left off.',
  icon: semanticIconComponent('object.bookmark'),
  keywords: 'mote context subscriptions receive pause resume reviewed unread progress 伙伴 订阅 开关 接收 暂停 恢复 进度 已读',
  savedSummary: () => 'Subscribed chats and reading progress',
  Pane: props => <MoteSourcesPane {...props} view="subscriptions" />
} as const satisfies SettingsModule

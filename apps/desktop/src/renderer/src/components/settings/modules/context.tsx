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
  keywords: 'human personal user accounts connections credentials 个人连接器 用户 个人 账号 验证 令牌 连接器',
  savedSummary: () => 'Personal accounts on this Host',
  Pane: HumanConnectorsPane
} as const satisfies SettingsModule

export const humanLarkSettingsModule = {
  id: 'human-lark', group: 'connectors', connectorIdentity: 'human', archetype: 'console',
  title: 'Lark', description: 'Verify your personal Feishu or Lark account on this Host.',
  icon: ({ size = 14 }) => <HumanConnectorIcon adapterId="feishu" size={size} />,
  keywords: 'human personal user account feishu token credentials lark account 飞书个人账号 飞书账号 用户 个人 账号 验证 令牌 连接器',
  savedSummary: () => 'Personal Feishu account and token setup',
  Pane: HumanLarkPane
} as const satisfies SettingsModule

export const humanSlackSettingsModule = {
  id: 'human-slack', group: 'connectors', connectorIdentity: 'human', archetype: 'console',
  title: 'Slack', description: 'Verify your Slack workspace account on the local Host.',
  icon: ({ size = 14 }) => <HumanConnectorIcon adapterId="slack" size={size} />,
  keywords: 'human personal user account workspace token credentials slack account slack 个人账号 用户 工作区 个人 账号 验证 令牌 连接器',
  savedSummary: () => 'Personal Slack account and token setup',
  Pane: HumanSlackPane
} as const satisfies SettingsModule

export const contextSourcesSettingsModule = {
  id: 'context-sources', branch: 'Human Context', group: 'human-context', archetype: 'console',
  title: 'Sources', description: 'Collect personal conversations on this Host, manage retention and backfill earlier dates.',
  icon: semanticIconComponent('object.folder-link'),
  keywords: 'human sources context channels sync collection history backfill retention 个人上下文 回填 留存 个人数据源 同步 采集 渠道',
  savedSummary: () => 'Personal chats, retention and saved history',
  Pane: HumanSourcesPane
} as const satisfies SettingsModule

export const contextSharingSettingsModule = {
  id: 'context-sharing', branch: 'Human Context', group: 'human-context', archetype: 'console',
  title: 'Sharing Overview', description: 'Review each conversation’s recipients and triggers, pause delivery or revoke a grant.',
  icon: semanticIconComponent('object.human-context'),
  keywords: 'human context sharing overview sources subscriptions pause receive hooks retention revoke 个人上下文 共享总览 共享给谁 共享 总览 来源 订阅 暂停 唤醒 留存 撤销',
  savedSummary: () => 'Recipients, wake rules and grants',
  Pane: ContextSharingPane
} as const satisfies SettingsModule

export const contextAccessSettingsModule = {
  id: 'context-access', group: 'human-context', archetype: 'console',
  title: 'Access & Permissions', description: 'Grant a Mote read access and approve individual messages sent on your behalf.',
  icon: semanticIconComponent('object.connection-code'),
  keywords: 'human context permissions grant revoke access privacy share disclosure approvals 访问权限 读取权限 个人 授权 访问 撤销 披露 批准',
  savedSummary: () => 'Read access and one-time approvals',
  Pane: props => <MoteSourcesPane {...props} view="access" />
} as const satisfies SettingsModule

export const contextSubscriptionsSettingsModule = {
  id: 'context-subscriptions', group: 'mote', branch: 'Agent Context', archetype: 'console',
  title: 'Subscriptions', description: 'Pause or resume an existing grant’s delivery and check reading progress for one Mote.',
  icon: semanticIconComponent('object.bookmark'),
  keywords: 'mote context subscriptions receive pause resume reviewed unread progress 伙伴上下文 伙伴订阅 伙伴接收 暂停接收 恢复接收 阅读进度 伙伴 订阅 开关 接收 暂停 恢复 进度 已读',
  savedSummary: () => 'Receiving, sync and reading progress',
  Pane: props => <MoteSourcesPane {...props} view="subscriptions" />
} as const satisfies SettingsModule

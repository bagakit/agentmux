import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { ContextSharingPane } from '../context/ContextSharingPane'
import { MoteSourcesPane } from '../context/ContextSettings'
import { HumanConnectorIcon, humanAdapters } from '../context/HumanConnectorCatalog'
import { HumanConnectorsPane, HumanConnectorPane } from '../context/HumanConnectors'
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

export const humanAdapterSettingsModules = humanAdapters.map(adapter => ({
  id: adapter.page, group: 'connectors', connectorIdentity: 'human', archetype: 'console',
  title: adapter.name, description: adapter.description,
  icon: ({ size = 14 }) => <HumanConnectorIcon adapterId={adapter.id} size={size} />,
  keywords: 'human personal user account 个人 账号 验证 连接器 ' + adapter.keywords,
  savedSummary: () => adapter.description,
  Pane: props => <HumanConnectorPane {...props} adapter={adapter} />
} as const satisfies SettingsModule))

export const contextSourcesSettingsModule = {
  id: 'context-sources', branch: 'Human Context', group: 'human-context', archetype: 'console',
  title: 'Sources', wideContent: true,
  description: 'New sources collect automatically when supported. Existing sources keep their settings.',
  icon: semanticIconComponent('object.human-context'),
  keywords: 'human sources context channels sync collection history backfill retention 个人上下文 回填 留存 个人数据源 来源 同步 采集 渠道',
  savedSummary: () => 'Personal sources, retention and saved history',
  Pane: HumanSourcesPane
} as const satisfies SettingsModule

export const contextSharingSettingsModule = {
  id: 'context-sharing', branch: 'Human Context', group: 'human-context', archetype: 'console',
  title: 'Sharing Overview', description: 'Review each conversation’s recipients and triggers, pause delivery or revoke a grant.',
  icon: semanticIconComponent('object.human-context'),
  keywords: 'human context share sharing overview sources subscriptions pause receive hooks retention revoke 个人上下文 共享总览 共享给谁 共享 总览 来源 订阅 暂停 唤醒 留存 撤销',
  savedSummary: () => 'Recipients, wake rules and grants',
  Pane: ContextSharingPane
} as const satisfies SettingsModule

export const contextAccessSettingsModule = {
  id: 'context-access', group: 'agents', archetype: 'console',
  title: 'Access & Permissions', description: 'Control page access, messages between Hosts, Agent creation and Mote sharing.',
  icon: semanticIconComponent('object.connection-code'),
  keywords: 'human context permissions grant revoke access privacy share disclosure approvals 访问权限 读取权限 个人 授权 访问 撤销 披露 批准',
  searchTargets: [
    { id: 'agent-page', title: 'Human Context', onThisPage: true, keywords: 'focus scroll screenshot capture 定位 翻页 截图' },
    { id: 'agent-screenshots', title: 'Allow page screenshots', onThisPage: true, keywords: 'browser capture PNG page images 浏览器截图 网页截图' },
    { id: 'agent-automation', title: 'Browser Use', onThisPage: true, description: 'Allow agents to interact with browser pages.', keywords: 'agent automation browser automation browser script page permission enable disable 浏览器使用 浏览器自动化 浏览器操作权限 网页操作权限' },
    { id: 'host-access', title: 'Cross-Host collaboration', onThisPage: true, keywords: 'agent messages creation remote trust revoke ssh a2a 跨主机 跨 Host 协作 信任 远程 创建' },
    { id: 'mote-access', title: 'Mote sharing', onThisPage: true, keywords: 'read send approvals 代发 共享' }
  ],
  savedSummary: () => 'Pages, Hosts and sharing',
  Pane: props => <MoteSourcesPane {...props} view="access" />
} as const satisfies SettingsModule

export const contextSubscriptionsSettingsModule = {
  id: 'context-subscriptions', group: 'mote', branch: 'Agent Context', archetype: 'console',
  title: 'Subscriptions', description: 'Manage delivery and track reading progress for one Mote.',
  icon: semanticIconComponent('object.bookmark'),
  keywords: 'mote context subscriptions receive pause resume reviewed unread progress 伙伴上下文 伙伴订阅 伙伴接收 暂停接收 恢复接收 阅读进度 伙伴 订阅 开关 接收 暂停 恢复 进度 已读',
  savedSummary: () => 'Receiving, sync and reading progress',
  Pane: props => <MoteSourcesPane {...props} view="subscriptions" />
} as const satisfies SettingsModule

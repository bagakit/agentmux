import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { HumanLarkPane, MoteSourcesPane } from '../context/ContextSettings'
import type { SettingsModule } from '../settings-catalog'

const artwork = new URL('../../../assets/connector-icons/feishu.ico', import.meta.url).href

export const humanLarkSettingsModule = {
  id: 'human-lark', group: 'connectors', connectorIdentity: 'human', archetype: 'console',
  title: 'Lark', description: 'Check the personal Feishu account on this device.',
  icon: ({ size = 14 }) => <img src={artwork} alt="" width={size} height={size} />,
  keywords: 'human personal user account feishu credentials 飞书 用户 个人 账号 验证 连接器',
  savedSummary: () => 'Personal account and credentials',
  Pane: HumanLarkPane
} as const satisfies SettingsModule

export const contextSourcesSettingsModule = {
  id: 'context-sources', group: 'human-context', archetype: 'console',
  title: 'Sources', description: 'Check when messages were collected from the chats you share.',
  icon: semanticIconComponent('object.folder-link'),
  keywords: 'human sources context channels sync collection history 数据源 同步 采集 渠道',
  savedSummary: () => 'Shared chats and sync status',
  Pane: props => <MoteSourcesPane {...props} view="sources" />
} as const satisfies SettingsModule

export const contextAccessSettingsModule = {
  id: 'context-access', group: 'human-context', archetype: 'console',
  title: 'Access & Permissions', description: 'Choose which chats a Mote can read.',
  icon: semanticIconComponent('object.connection-code'),
  keywords: 'human context permissions grant revoke access privacy share 个人 授权 访问 撤销',
  savedSummary: () => 'Grant or revoke access to a chat',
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

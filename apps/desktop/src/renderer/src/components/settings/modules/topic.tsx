import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { TopicDirectorySettingsPane } from '../TopicDirectorySettingsPane'
import { PromotionSettingsPane } from '../PromotionSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { TOPIC_DIRECTORY_INITIAL_VIEW_DEFAULT } from '../../../../../shared/contracts'

const TopicIcon = semanticIconComponent('object.topic')
const PromotionIcon = semanticIconComponent('object.promotion')

export const topicSettingsModule = {
  id: 'topic', archetype: 'preference', group: 'space', title: 'Topic', icon: TopicIcon,
  description: 'Choose whether the Topic directory opens to discussions or saved knowledge.',
  keywords: 'topic topics category categories knowledge directory discussion 主题 分类 知识 话题目录 主题目录',
  searchTargets: [
    { id: 'topic-directory-initial-view', title: 'Initial directory view', keywords: 'topics knowledge default starting view 初始 默认 知识 话题知识 主题知识' },
    { id: 'topic-directory', title: 'Topic directory or current Space', description: 'Open the directory when available, or return to your workspace.', keywords: 'open topic directory category knowledge 主题 分类 打开话题目录', kind: 'action' }
  ],
  savedSummary: config => `Opens ${(config.topicDirectoryInitialView ?? TOPIC_DIRECTORY_INITIAL_VIEW_DEFAULT) === 'knowledge' ? 'Knowledge' : 'Topics'}`,
  Pane: TopicDirectorySettingsPane
} as const satisfies SettingsModule

export const motePromotionSettingsModule = {
  id: 'mote-promotion', archetype: 'preference', group: 'mote', title: 'Promotion', icon: PromotionIcon,
  description: 'Allow or prevent new promotions from Topics and Agents.',
  keywords: 'mote thread promotion promote agent topic allow enable growth 晋升 允许 开关 伙伴 成长',
  searchTargets: [
    { id: 'promotion.enabled', title: 'Allow promotion', keywords: 'allow enable disable agent topic 允许 晋升 开关' },
    { id: 'topic-directory', title: 'Topic → Mote', keywords: 'topic mote promote 主题晋升 话题晋升', kind: 'info' },
    { id: 'agent-promotion', title: 'Agent → Mote', keywords: 'agent mote thread 对话 伙伴 空间', kind: 'info' },
    { id: 'mote-configuration', title: 'Mote Profile and Quick mode', keywords: 'mote personality appearance main agent executor recovery connection 配置 人格 外观 连接', kind: 'action' }
  ],
  savedSummary: config => config.promotion?.enabled === false ? 'New promotions off' : 'New promotions allowed',
  Pane: PromotionSettingsPane
} as const satisfies SettingsModule

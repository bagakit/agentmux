import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { resolveA2ANotifications, type A2ANotificationPreference } from '../../../../../shared/a2a-preferences'
import { A2ASettingsPane } from '../A2ASettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

async function saveNotifications(notifications: A2ANotificationPreference, expected: A2ANotificationPreference): Promise<void> {
  await saveConfigSlice((current, value: A2ANotificationPreference) => ({ ...current, a2a: { ...current.a2a, notifications: value } }), notifications, expected)
}

export const a2aSettingsModule = {
  id: 'a2a', archetype: 'preference', group: 'agents', branch: 'Communication', title: 'A2A',
  description: 'Choose how to be notified when a background Agent receives a message from another Agent.',
  icon: semanticIconComponent('object.agent-messaging'),
  keywords: 'a2a agent message inbox arrival notification silent notify global 来信 提醒 静默',
  searchTargets: [
    { id: 'a2a-notifications', title: 'Incoming message notifications', keywords: 'follow global silent notify banner sound 来信通知 后台消息 系统通知' },
    { id: 'h2a', title: 'H2A', description: 'Human-to-Agent input and delivery receipts.', keywords: 'human to agent 人到智能体 用户消息 输入回执', kind: 'info' },
    { id: 'mailbox', title: 'Mailbox', description: 'Where to find messages and notices for one Agent.', keywords: 'inbox outbox dispatch collaboration 邮箱 收件箱 发件箱', kind: 'info' }
  ],
  savedSummary: config => ({ 'follow-global': 'Follow global notifications', silent: 'Silent', notify: 'Notify for background messages' })[resolveA2ANotifications(config)],
  Pane({ config, onNavigate }) { return <A2ASettingsPane notifications={resolveA2ANotifications(config)} {...(config.notifications ? { globalNotifications: config.notifications } : {})} onSave={saveNotifications} onOpenNotifications={() => onNavigate('notifications')} /> }
} as const satisfies SettingsModule

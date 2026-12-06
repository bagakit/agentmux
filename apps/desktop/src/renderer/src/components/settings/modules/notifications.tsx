import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { NOTIFICATION_TIERS, resolveNotificationModeId, resolveNotificationSound } from '../../../../../shared/notification-presentation'
import type { AppConfig } from '../../../../../shared/contracts'
import { NotificationSettingsPane, offBannerSummary } from '../NotificationSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

const ThemeObjectNotificationsIcon = semanticIconComponent('object.notifications')


async function saveNotifications(notifications: NonNullable<AppConfig['notifications']>, expected: NonNullable<AppConfig['notifications']>): Promise<void> {
  await saveConfigSlice((current, value: NonNullable<AppConfig['notifications']>) => ({ ...current, notifications: value }), notifications, expected)
}

export const notificationsSettingsModule = {
  id: 'notifications', archetype: 'preference',
  group: 'preferences',
  title: 'Notifications',
  description: 'Choose how long desktop banners stay visible and whether they play a sound.',
  icon: ThemeObjectNotificationsIcon,
  keywords: 'notification alert attention dwell duration banner needs you done error until dismiss sound audio silent mute chime 通知 提醒 声音 静音',
  searchTargets: [
    { id: 'notification-dwell', title: 'Desktop banner duration', keywords: 'notification dwell banner attention duration dismiss' },
    { id: 'notification-sound', title: 'Sound', keywords: 'system notification audio silent mute' },
  ],
  savedSummary(config) {
    const mode = resolveNotificationModeId(config)
    const tier = NOTIFICATION_TIERS.find((candidate) => candidate.id === mode)!
    return mode === 'off' ? offBannerSummary(config.a2a, resolveNotificationSound(config)) : `${tier.label} · ${resolveNotificationSound(config) ? 'Sound on' : 'Silent'}`
  },
  Pane({ config, onNavigate }) {
    return <NotificationSettingsPane a2a={config.a2a} onOpenA2A={() => onNavigate('a2a', 'a2a-notifications')} notifications={config.notifications} onSave={saveNotifications} />
  }
} as const satisfies SettingsModule

import { ConnectionHostingSettings } from '../ConnectionHostingSettings'
import { manualConnectionPlatforms } from '../../../lib/manual-connection-platforms'
import type { SettingsModule } from '../settings-catalog'
const platform = manualConnectionPlatforms.telegram
// Telegram's original mark from https://telegram.org/tour/screenshots.
const artwork = new URL('../../../assets/connector-icons/telegram.png', import.meta.url).href
function ChannelIcon({ size = 14 }: { size?: number | undefined }) { return <img src={artwork} width={size} height={size} alt="" /> }
export const telegramSettingsModule = {
  id: 'telegram', archetype: 'console', group: 'connectors', connectorIdentity: 'agent', title: platform.title,
  description: 'Share conversations with your Agents through a Telegram bot.',
  channel: { adapterId: platform.adapterId, domains: [{ domain: platform.domain, title: platform.title }], icon: ChannelIcon },
  icon: ChannelIcon, keywords: 'telegram channel bot token chat group topic telegram bot telegram 机器人 电报机器人 电报 频道 群 机器人',
  savedSummary: () => 'Bot credentials, connection checks and conversation setup',
  Pane({ active, onClose, navigationRequest }) { return <ConnectionHostingSettings platform={platform} platformIcon={ChannelIcon} active={active} channel="telegram" onClose={onClose} navigationRequest={navigationRequest} /> }
} as const satisfies SettingsModule

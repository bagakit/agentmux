import { ConnectionHostingSettings } from '../ConnectionHostingSettings'
import { manualConnectionPlatforms } from '../../../lib/manual-connection-platforms'
import type { SettingsModule } from '../settings-catalog'
const platform = manualConnectionPlatforms.slack
// Original Slack mark from https://a.slack-edge.com/9cc0056/img/icons/favicon-32.png (https://slack.com/media-kit).
const artwork = new URL('../../../assets/connector-icons/slack.png', import.meta.url).href
function ChannelIcon({ size = 14 }: { size?: number | undefined }) { return <img src={artwork} width={size} height={size} alt="" /> }
export const slackSettingsModule = {
  id: 'slack', archetype: 'console', group: 'connectors', connectorIdentity: 'agent', title: platform.title,
  description: 'Connect a Slack bot with bot and app tokens from the same Socket Mode app.',
  channel: { adapterId: platform.adapterId, domains: [{ domain: platform.domain, title: platform.title }], icon: ChannelIcon },
  icon: ChannelIcon, keywords: 'slack channel bot token app token socket mode app mention slack bot slack 机器人 频道 群 机器人 工作区',
  savedSummary: () => 'Workspace, bot tokens and channel setup',
  Pane({ active, onClose, navigationRequest }) { return <ConnectionHostingSettings platform={platform} platformIcon={ChannelIcon} active={active} channel="slack" onClose={onClose} navigationRequest={navigationRequest} /> }
} as const satisfies SettingsModule

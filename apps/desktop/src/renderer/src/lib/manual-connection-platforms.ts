import { CHANNEL_PRESENTATIONS } from '../../../shared/channel-presentation'
/** Renderer copy and setup guidance only. The Host adapter verifies protocol support and identity. */
export const manualConnectionPlatforms = {
  discord: {
    ...CHANNEL_PRESENTATIONS.discord, domain: 'discord.com', consoleUrl: 'https://discord.com/developers/applications', consoleLabel: 'Developer Portal',
    credentialLabel: 'Bot token',
    credentialHint: 'Copy the bot token from the Bot page.',
    createHint: 'If you need a bot, create an application in the Developer Portal first.',
    setupTitle: 'Connect Discord channels',
    steps: ['On the Bot page, enable Message Content Intent for ordinary channel text.', 'Install the bot in your server with View Channels, Send Messages and Read Message History. Attach Files is needed for files; threads also need Send Messages in Threads.', 'In an Agent’s menu, choose the exact channel to share. Member input grants are managed separately.'],
    limits: 'Saving credentials does not confirm Gateway connection, channel access or message delivery. Check this connection and the selected channel separately.'
  },
  telegram: {
    ...CHANNEL_PRESENTATIONS.telegram, domain: 'telegram.org', consoleUrl: 'https://t.me/BotFather', consoleLabel: 'BotFather',
    credentialLabel: 'Bot token',
    credentialHint: 'Copy the token from BotFather.',
    createHint: 'Use /newbot in BotFather if you need to create a bot.',
    setupTitle: 'Connect Telegram conversations',
    steps: ['Add the bot to your group, or start a direct chat with it.', 'To share ordinary group conversation, disable Group Privacy in BotFather or grant the bot administrator access. The bot can receive only messages Telegram makes available to it.', 'Choose the exact chat ID in an Agent’s menu. For a forum topic, use chat ID:topic ID. Member input grants remain separate.'],
    limits: 'Text input and replies are supported. Files and native answer buttons are not supported yet. Long polling requires this bot’s existing webhook to be removed by its owner; AgentMux does not remove it. Telegram retains pending updates for at most 24 hours. A lost send receipt remains unknown and is not automatically sent again.'
  },
  slack: {
    ...CHANNEL_PRESENTATIONS.slack, domain: 'slack.com', consoleUrl: 'https://api.slack.com/apps', consoleLabel: 'Slack apps',
    credentialLabel: 'Bot token',
    tokenPair: { botPrefix: 'xoxb-', appPrefix: 'xapp-', appLabel: 'App token' },
    credentialHint: 'Use a dedicated Socket Mode app installed in one workspace.',
    createHint: 'Copy the bot token from OAuth & Permissions and the app token from Basic Information.',
    setupTitle: 'Connect Slack channels',
    steps: ['Enable Socket Mode and subscribe to the app_mention bot event.',
      'Grant the bot app_mentions:read, users:read, channels:read, groups:read and chat:write. Reinstall the app after changing scopes.',
      'Invite the bot to the channel. Choose that channel in the Agent menu, then grant input access to individual members.'],
    limits: 'Only authorized @mentions reach the Agent. Shared replies go to the channel. Direct messages, cross-workspace channels, files and interactive buttons are unsupported.'
  }
} as const
export type ManualConnectionPlatform = typeof manualConnectionPlatforms[keyof typeof manualConnectionPlatforms]
export function manualConnectionPlatform(channel: string): ManualConnectionPlatform | undefined {
  return Object.hasOwn(manualConnectionPlatforms, channel) ? manualConnectionPlatforms[channel as keyof typeof manualConnectionPlatforms] : undefined
}

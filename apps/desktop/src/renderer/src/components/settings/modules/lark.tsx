import { CHANNEL_PRESENTATIONS } from '../../../../../shared/channel-presentation'
import { ConnectionHostingSettings } from '../ConnectionHostingSettings'
import { LarkDocumentTitleSettings } from '../LarkDocumentTitleSettings'
import type { SettingsModule } from '../settings-catalog'
const feishuArtwork = new URL('../../../assets/connector-icons/feishu.ico', import.meta.url).href
function ChannelIcon({ size = 14 }: { size?: number | undefined }) { return <img src={feishuArtwork} width={size} height={size} alt="" /> }
const platform = CHANNEL_PRESENTATIONS.lark
export const larkSettingsModule = {
  id: 'lark', archetype: 'console', group: 'connectors', connectorIdentity: 'agent', title: 'Lark',
  description: 'Connect a Feishu or Lark bot to chat with your Agents.',
  channel: { adapterId: platform.adapterId, domains: [{ domain: 'open.feishu.cn', title: 'Feishu' }, { domain: 'open.larksuite.com', title: 'Lark' }], icon: ChannelIcon },
  icon: ChannelIcon, keywords: 'channel agent conversation feishu lark chat connector application bot scan qr lark bot feishu bot 对话 飞书机器人 飞书 群聊 连接器 扫码 机器人',
  searchTargets: [
    { id: 'document-title-previews', title: 'Document title previews', keywords: 'personal link preview feishu 文档标题预览 链接预览', kind: 'action' }
  ],
  savedSummary: () => 'Service control, bot applications and connection setup',
  Pane({ active, onClose, navigationRequest }) {
    return <div className="settings-pane-stack lark-settings">
      <ConnectionHostingSettings platform={platform} active={active} onClose={onClose} navigationRequest={navigationRequest} />
      <LarkDocumentTitleSettings active={active} />
    </div>
  }
} as const satisfies SettingsModule

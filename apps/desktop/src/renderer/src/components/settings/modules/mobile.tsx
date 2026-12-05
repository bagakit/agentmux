import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { DeviceManagementSettings } from '../DeviceManagementSettings'
import type { SettingsModule } from '../settings-catalog'

export const mobileSettingsModule = {
  id: 'mobile', archetype: 'console',
  group: 'mobile',
  title: 'Mobile Connection',
  description: 'Pair a phone or browser using a QR code or link, and manage device access.',
  icon: semanticIconComponent('object.mobile-access'),
  keywords: 'phone browser mobile device relay access network qr code pairing link 手机连接 移动端 手机 浏览器 设备 连接 局域网 扫码 二维码 配对 连接链接',
  savedSummary: () => 'Phone and device access',
  Pane({ active }) {
    return <div className="settings-pane-stack settings-devices-pane"><DeviceManagementSettings active={active} /></div>
  }
} as const satisfies SettingsModule

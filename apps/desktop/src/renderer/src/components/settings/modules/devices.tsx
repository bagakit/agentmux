import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { deferredSettingsPane } from '../deferred-settings-pane'
import type { SettingsModule } from '../settings-catalog'

const title = 'Devices'
export const devicesSettingsModule = {
  id: 'devices', archetype: 'console', group: 'cluster', title,
  wideContent: true,
  description: 'Manage saved devices, open Remote View and check machine resources.',
  icon: semanticIconComponent('object.hosts'),
  keywords: 'device machines CPU memory storage resources SSH Tailcat Relay connections 设备 机器 远程视图 已保存设备',
  searchTargets: [
    { id: 'mesh-machines', title: 'Cluster machine resources', description: 'CPU, memory, storage volume and sample coverage.', keywords: '设备资源 设备监控 内存 存储', kind: 'info' },
    { id: 'add-device', title: 'Add a device by access link', keywords: '添加设备 访问链接', kind: 'action' }
  ],
  savedSummary: () => 'Saved connections and Remote View.',
  Pane: deferredSettingsPane('settings-devices', title, () => import('../DevicesSettingsPane').then(module => module.DevicesSettingsPane))
} as const satisfies SettingsModule

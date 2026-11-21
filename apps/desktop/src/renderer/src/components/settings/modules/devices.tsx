import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { DevicesSettingsPane } from '../DevicesSettingsPane'
import type { SettingsModule } from '../settings-catalog'

export const devicesSettingsModule = {
  id: 'devices', archetype: 'console', group: 'cluster', title: 'Devices',
  contentWidth: 1080,
  description: 'Manage saved devices, open Remote View and check machine resources.',
  icon: semanticIconComponent('object.hosts'),
  keywords: 'device machines CPU memory storage resources SSH Tailcat Relay connections 设备 机器',
  searchTargets: [
    { id: 'mesh-machines', title: 'Cluster machine resources', description: 'CPU, memory, storage volume and sample coverage.', kind: 'info' }
  ],
  savedSummary: () => 'Saved connections and Remote View.',
  Pane: DevicesSettingsPane
} as const satisfies SettingsModule

import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { deferredSettingsPane } from '../deferred-settings-pane'
import type { SettingsModule } from '../settings-catalog'

const title = 'Mesh'
export const hostsSettingsModule = {
  id: 'hosts', archetype: 'console', group: 'cluster', title,
  wideContent: true,
  description: 'Inspect your network topology, gateways and paths between devices.',
  icon: semanticIconComponent('object.relationships'),
  keywords: 'mesh topology gateway paths routes peers connections cluster network map hosts 组网 网关',
  searchTargets: [
    { id: 'mesh-paths', title: 'Mesh network overview', description: 'Inspect gateways and paths between network peers.', keywords: '网络拓扑 连接路径 网络地图', kind: 'info' }
  ],
  savedSummary: () => 'Network topology and gateways',
  Pane: deferredSettingsPane('settings-mesh', title, () => import('../MeshSettingsPane').then(module => module.MeshSettingsPane))
} as const satisfies SettingsModule

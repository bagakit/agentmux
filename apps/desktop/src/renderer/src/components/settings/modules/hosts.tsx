import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { deferredSettingsPane } from '../deferred-settings-pane'
import type { SettingsModule } from '../settings-catalog'

const title = 'Mesh'
export const hostsSettingsModule = {
  id: 'hosts', archetype: 'console', group: 'cluster', title,
  contentWidth: 1080,
  description: 'See how this device participates in the network.',
  icon: semanticIconComponent('object.relationships'),
  keywords: 'mesh topology gateway paths routes peers connections cluster network map 组网 拓扑',
  searchTargets: [
    { id: 'mesh-paths', title: 'Mesh network overview', description: 'Network topology, paths and saved devices.', kind: 'info' }
  ],
  savedSummary: () => 'Network topology and gateways.',
  Pane: deferredSettingsPane('settings-mesh', title, () => import('../MeshSettingsPane').then(module => module.MeshSettingsPane))
} as const satisfies SettingsModule

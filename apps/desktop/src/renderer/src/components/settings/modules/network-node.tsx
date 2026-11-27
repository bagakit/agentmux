import { NodePublicationIcon } from '../NodePublicationObservation'
import { deferredSettingsPane } from '../deferred-settings-pane'
import type { SettingsModule } from '../settings-catalog'

const title = 'Node'
export const networkNodeSettingsModule = {
  id: 'network-node', archetype: 'console', group: 'cluster', title,
  wideContent: true,
  description: 'Manage what this device shares and how other devices connect.',
  keywords: 'node publish identity alias shared resources directories paths access permissions listener relay gateway tailcat ssh host hostname user port key projects trust 节点 发布 权限',
  icon: NodePublicationIcon,
  savedSummary: () => 'Sharing, Gateway, Tailcat and SSH',
  searchTargets: [
    { id: 'publishing', title: 'Node profile and shared folders', kind: 'field' },
    { id: 'monitoring', title: 'Private service resources', kind: 'info' },
    { id: 'mesh-configuration', title: 'Gateway settings', description: 'Network role, peer trust and Relay addresses.', kind: 'field' },
    { id: 'mesh-link', title: 'Original node access link', description: 'Create a link to an original endpoint.', kind: 'action' },
    { id: 'mesh-device-approval', title: 'Approve a device key', kind: 'field' },
    { id: 'incoming', title: 'Tailcat incoming connections and client keys', kind: 'field' },
    { id: 'mesh-devices', title: 'Manage saved SSH and Tailcat connections', kind: 'field' },
    { id: 'add-ssh', title: 'Add an SSH connection', kind: 'action' },
    { id: 'add-tailcat', title: 'Add a Tailcat connection', kind: 'action' }
  ],
  Pane: deferredSettingsPane('settings-node', title, () => import('../ClusterNodeSettingsPane').then(module => module.ClusterNodeSettingsPane))
} as const satisfies SettingsModule

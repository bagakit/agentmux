import { NodePublicationIcon } from '../NodePublicationObservation'
import { deferredSettingsPane } from '../deferred-settings-pane'
import type { SettingsModule } from '../settings-catalog'

const title = 'Node'
export const networkNodeSettingsModule = {
  id: 'network-node', archetype: 'console', group: 'cluster', title,
  wideContent: true,
  description: 'Manage sharing, incoming access and saved connections to other devices.',
  keywords: 'node publish identity alias shared resources directories paths access permissions listener relay gateway tailcat ssh host hostname user port key projects trust 节点 发布 权限 资源共享 节点配置',
  icon: NodePublicationIcon,
  savedSummary: () => 'Sharing, Gateway, Tailcat and Connections',
  searchTargets: [
    { id: 'publishing', title: 'Node profile and shared folders', keywords: 'Node alias 节点别名 共享文件夹 共享目录 节点发布', kind: 'field' },
    { id: 'monitoring', title: 'Private service resources', keywords: '服务资源', kind: 'info' },
    { id: 'mesh-configuration', title: 'Gateway settings', description: 'Network role, peer trust and Relay addresses.', keywords: '网关设置 中继地址', kind: 'field' },
    { id: 'mesh-link', title: 'Original node access link', description: 'Create a link to an original endpoint.', keywords: '访问链接', kind: 'action' },
    { id: 'mesh-device-approval', title: 'Approve a device key', keywords: '设备审批', kind: 'field' },
    { id: 'incoming', title: 'Tailcat incoming connections and client keys', keywords: '传入连接 客户端密钥', kind: 'field' },
    { id: 'mesh-devices', title: 'Manage saved SSH and Tailcat connections', keywords: '已保存连接 主机连接', kind: 'field' },
    { id: 'add-ssh', title: 'Add an SSH connection', keywords: '添加 SSH 连接', kind: 'action' },
    { id: 'add-tailcat', title: 'Add a Tailcat connection', keywords: '添加 Tailcat 连接', kind: 'action' }
  ],
  Pane: deferredSettingsPane('settings-node', title, () => import('../ClusterNodeSettingsPane').then(module => module.ClusterNodeSettingsPane))
} as const satisfies SettingsModule

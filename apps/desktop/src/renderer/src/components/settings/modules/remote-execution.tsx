import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { meshAddNetworkField } from '../../SettingsNavigation'
import { deferredSettingsPane } from '../deferred-settings-pane'
import type { SettingsModule } from '../settings-catalog'

const title = 'Quick'
export const remoteExecutionSettingsModule = {
  id: 'remote-execution', archetype: 'console', group: 'cluster', title,
  wideContent: true,
  description: 'Get connected and work across devices, step by step.',
  keywords: 'onboarding setup relay gateway pair identity open device work agent remote execution prepare resume guide quick start 跨设备工作 快速开始 接入 向导 远程执行',
  icon: semanticIconComponent('object.remote-execution'),
  savedSummary: () => 'Connect, share and work across devices',
  searchTargets: [
    { id: 'mesh-join', title: 'Connect to a Relay Gateway', keywords: '加入网络 中继网关', kind: 'action' },
    { id: meshAddNetworkField, title: 'Add a Mesh network', keywords: 'group invitation gateway code 群组邀请 网络邀请 加入组网', kind: 'action' },
    { id: 'mesh-share', title: 'Share a device', keywords: '共享设备 分享设备', kind: 'action' },
    { id: 'prepare', title: 'Start cross-device work in Launcher', keywords: '开始跨设备工作 启动远程工作', kind: 'action' },
    { id: 'guide', title: 'Step-by-step remote execution guide', keywords: '远程执行指南', kind: 'info' },
    { id: 'bindings', title: 'Continue existing remote work', keywords: '继续远程工作', kind: 'info' },
    { id: 'routes', title: 'Direct and delegated work routes', keywords: '执行路径 委托路径', kind: 'field' }
  ],
  Pane: deferredSettingsPane('settings-quick', title, () => import('../quick/ClusterQuickSettingsPane').then(module => module.ClusterQuickSettingsPane))
} as const satisfies SettingsModule

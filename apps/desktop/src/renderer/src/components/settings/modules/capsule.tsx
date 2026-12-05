import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { CapsuleSettingsPane } from '../CapsuleSettingsPane'
import type { SettingsModule } from '../settings-catalog'

const CapsuleIcon = semanticIconComponent('object.capsule')

const hosting = { field: 'capsule-service', title: 'Page Hosting', revealField: true } as const
const runtime = { field: 'capsule-runtime', title: 'Runtime & Isolation', revealField: true } as const
const library = { field: 'capsule-pages', title: 'Page Library', revealField: true } as const

export const capsuleSettingsModule = {
  id: 'capsule', archetype: 'console', group: 'capsule', title: 'Capsule', icon: CapsuleIcon,
  description: 'Host generated pages, choose how they run and manage your page library.',
  keywords: 'capsule persistent pages html static spa managed storage root isolated injected theme hitl 胶囊 页面 托管 隔离 注入',
  subpages: [hosting, runtime, library],
  searchTargets: [
    { id: hosting.field, title: hosting.title, keywords: 'page service runtime start stop independent 页面托管 页面服务', kind: 'action' },
    { id: runtime.field, title: runtime.title, keywords: 'new page defaults runtime and isolation 运行与隔离 新页面默认设置' },
    { id: 'capsule-storage', title: 'Default content management', keywords: 'managed path storage 内容管理' },
    { id: 'capsule-mode', title: 'Default run mode', keywords: 'isolated injected 运行模式 页面隔离' },
    { id: 'capsule-theme', title: 'Follow App theme', keywords: 'style inheritance 跟随应用主题' },
    { id: 'capsule-root', title: 'New managed content location', keywords: 'directory root path 托管目录' },
    { id: library.field, title: library.title, keywords: 'registered pages open copy page identity 页面库 已注册页面', kind: 'info' },
    { id: 'capsule-import', title: 'Import a page directory', keywords: 'html build spa 导入页面', kind: 'action' }
  ],
  savedSummary: () => 'Persistent pages, isolation and interaction',
  Pane({ active }) { return <CapsuleSettingsPane active={active} /> }
} as const satisfies SettingsModule

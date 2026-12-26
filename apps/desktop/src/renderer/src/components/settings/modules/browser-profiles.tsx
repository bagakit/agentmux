import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { BrowserProfilesSettingsPane } from '../BrowserProfilesSettingsPane'
import type { SettingsModule } from '../settings-catalog'

const ThemeObjectProfilesIcon = semanticIconComponent('object.contact')

export const browserProfilesSettingsModule = {
  id: 'browser-profiles', archetype: 'library',
  wideContent: true,
  group: 'browser-use',
  title: 'Browser Profiles',
  description: 'Each Profile keeps its own sign-ins, site data, network and device settings.',
  icon: ThemeObjectProfilesIcon,
  keywords: 'browser & profiles browser profile profiles 浏览器与配置文件 浏览器环境 sign-in signin login cookies site data identity account import chrome default proxy network route environment fingerprint language locale timezone location screen hardware client hints',
  searchTargets: [
    { id: 'browser-profiles', title: 'Browser Profiles', keywords: 'profile sign-in cookies 浏览器配置文件 登录环境 网站数据 代理设置 import default rename color proxy network route environment fingerprint language locale timezone location screen hardware client hints' },
  ],
  savedSummary: () => '',
  Pane({ active, onClose, onNavigate }) {
    return <BrowserProfilesSettingsPane active={active} onClose={onClose} onOpenBrowserUse={() => onNavigate('context-access', 'agent-automation')} />
  }
} as const satisfies SettingsModule

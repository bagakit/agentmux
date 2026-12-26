import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { api } from '../../../lib/api'
import { BrowserSettingsPane, type BrowserPreferences } from '../BrowserSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

const ThemeObjectBrowserIcon = semanticIconComponent('object.browser')


/** An empty check address is no check at all, so it is stored as absent rather than as an empty string. */
function withPreferences(browser: import('../../../../../shared/contracts').BrowserConfig, value: BrowserPreferences) {
  const { exitCheckUrl, newPageSpace, newPageFocus, newPageSurvey, ...rest } = value
  const { exitCheckUrl: _old, ...kept } = browser
  const url = exitCheckUrl.trim()
  return { ...kept, ...rest, newPagePlacement: { ...browser.newPagePlacement, space: newPageSpace, focus: newPageFocus, survey: newPageSurvey }, ...(url ? { exitCheckUrl: url } : {}) }
}

async function saveBrowser(value: BrowserPreferences, expected: BrowserPreferences): Promise<void> {
  await saveConfigSlice((current, preferences: BrowserPreferences) => ({ ...current, browser: withPreferences(current.browser, preferences) }), value, expected)
}

export const browserSettingsModule = {
  id: 'browser', archetype: 'preference',
  group: 'browser-use',
  title: 'Pages & Resources',
  description: 'Manage page placement, memory, Agent access and the system default browser.',
  icon: ThemeObjectBrowserIcon,
  keywords: 'browser & profiles 浏览器与配置文件 浏览器设置 browser resources memory release restore process idle agent automation drive page permission website new page window tab region space focus survey popup',
  searchTargets: [
    { id: 'new-page-space', title: 'New webpages in Space', keywords: 'website new page window tab region destination' },
    { id: 'new-page-focus', title: 'New webpages in Focus', keywords: 'website new page window tab region destination' },
    { id: 'new-page-survey', title: 'New webpages in Survey', keywords: 'website new page window tab region destination' },
    { id: 'agent-screenshots', title: 'Allow page screenshots', onThisPage: true, keywords: 'browser capture PNG page images 浏览器截图 网页截图' },
    { id: 'agent-automation', title: 'Browser Use', onThisPage: true, description: 'Allow agents to interact with browser pages.', keywords: 'agent automation browser automation browser script page permission enable disable 浏览器使用 浏览器自动化 浏览器操作权限 网页操作权限' },
    { id: 'automatic-memory-release', title: 'Automatically release safe idle pages', keywords: 'browser resources memory release restore idle pages 内存回收 自动释放闲置页面' },
    { id: 'default-browser', title: 'Default browser', onThisPage: true, keywords: 'http https system settings 默认浏览器', kind: 'action' },
    { id: 'browser-resources', onThisPage: true, title: 'Browser resources', keywords: 'memory process release restore idle pages 浏览器资源 页面资源' },
    { id: 'exit-check', title: 'Exit check', keywords: 'proxy exit ip address route network check 网络检查 出口检测' },
  ],
  savedSummary: (config) => config.browser.agentAutomation === true ? 'Automation on' : 'Automation off',
  Pane({ config, active }) {
    return <BrowserSettingsPane active={active} browser={config.browser} onSave={saveBrowser} onForget={api.browser.forgetAppLinkScheme} />
  }
} as const satisfies SettingsModule
